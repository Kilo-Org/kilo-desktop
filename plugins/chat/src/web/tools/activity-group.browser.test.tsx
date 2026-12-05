import type {
	PermissionRequest,
	SessionMessageAssistant,
	SessionMessageAssistantReasoning,
	SessionMessageAssistantTool,
	SessionMessageInfo,
} from "@kilocode/client";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { definePlugin } from "@kilo-desktop/kernel";
import { KernelProvider } from "@kilo-desktop/kernel/web";

import { AutoApprove, ToolRenderer } from "../../contracts";
import { activateAutoApprove } from "../../main/auto-approve";
import { renderInKernel } from "../../test/kernel-harness";
import {
	assistantMessage,
	nextTime,
	permissionRequest,
	reasoning,
	text,
	tool,
	userMessage,
} from "../../test/kilo2/fixtures";
import { PendingInteractionsProvider } from "../interactions/PendingInteractionsContext";
import { implementPermissionAutoAnswer } from "../interactions/visible-permissions";
import { ChatSessionProvider } from "../runtime/store/chat-session";
import { ChatStore, isChatSessionRunning } from "../runtime/store/chat-store";
import { ChatStoreProvider, useSessionSlice } from "../runtime/store/hooks";
import { createFakeClient, serverEvent } from "../runtime/store/test-fixtures";
import type { ChatSession } from "../runtime/store/types";
import { TurnScopeContext } from "../thread/transcript-hooks";
import {
	buildTimelineRows,
	type ActivityGroupRow,
	type TimelineRow,
} from "../timeline/timeline-rows";
import {
	ActivityGroup,
	DisclosureMemoryProvider,
	ManualDisclosureProvider,
} from "./activity-group";
import { BUILTIN_TOOL_RENDERERS } from "./builtin-renderers";
import { ToolRenderersProvider } from "./tool-renderers";

const CHAT = "ses_activity";

/** The ActivityGroup rows of a transcript, including those a settled turn folded. */
function activityGroupsOf(rows: readonly TimelineRow[]): ActivityGroupRow[] {
	return rows.flatMap((row) =>
		row.type === "ActivityGroup"
			? [row]
			: row.type === "TurnWorkFold"
				? row.children.filter((child) => child.type === "ActivityGroup")
				: [],
	);
}

/** Builds the rows, reusing the previous build's like the transcript does. */
class RowBuilder {
	#rows: readonly TimelineRow[] | undefined;

	build(session: ChatSession, running: boolean): readonly TimelineRow[] {
		this.#rows = buildTimelineRows(
			{ messages: session.messages, interactions: session.interactions, running },
			{ previous: this.#rows },
		);
		return this.#rows;
	}
}

/**
 * The chat's activity groups as the transcript builds them: rows from the
 * store's messages (reusing the previous build's rows), each under its turn's
 * scope and its own manual-disclosure memory. A new `revision` remounts them.
 */
function ActivityGroups({ revision }: { revision: number }) {
	const session = useSessionSlice(CHAT, (current) => current, undefined);
	const [builder] = useState(() => new RowBuilder());
	if (!session) return null;
	const running = isChatSessionRunning(session);
	const rows = builder.build(session, running);
	return activityGroupsOf(rows).map((row) => (
		<TurnScopeContext.Provider
			key={`${revision}:${row.key}`}
			value={{ turnId: row.turnId, live: running, latest: true }}
		>
			<ManualDisclosureProvider scope={row.key}>
				<ActivityGroup row={row} />
			</ManualDisclosureProvider>
		</TurnScopeContext.Provider>
	));
}

interface ShowOptions {
	/** The session runs: its (only) turn is live. */
	readonly running?: boolean;
	readonly permissions?: readonly PermissionRequest[];
	readonly autoApprove?: boolean;
	/** Fake the component's timers once the chat has loaded. */
	readonly fakeTimers?: boolean;
}

/**
 * The activity groups of `CHAT` holding `messages` in a real `ChatStore`,
 * rendered in a booted kernel whose kilo.chat window contributes the builtin
 * tool renderers.
 */
async function show(messages: SessionMessageInfo[], options: ShowOptions = {}) {
	const fake = createFakeClient();
	fake.transcripts.set(CHAT, messages);
	if (options.running) fake.active.add(CHAT);
	if (options.permissions) fake.permissions.set(CHAT, [...options.permissions]);
	const store = new ChatStore({
		client: fake.client,
		onError: () => undefined,
		backgroundReads: false,
	});
	store.retain(CHAT);
	await vi.waitFor(() => expect(store.getSession(CHAT)?.status.loadState.type).toBe("ready"));

	const tree = (revision: number | null): ReactNode => (
		<ChatStoreProvider store={store}>
			<ChatSessionProvider sessionId={CHAT}>
				<ToolRenderersProvider>
					<PendingInteractionsProvider>
						<DisclosureMemoryProvider>
							{revision === null ? null : <ActivityGroups revision={revision} />}
						</DisclosureMemoryProvider>
					</PendingInteractionsProvider>
				</ToolRenderersProvider>
			</ChatSessionProvider>
		</ChatStoreProvider>
	);
	const host = await renderInKernel(tree(0), {
		...(options.autoApprove
			? { chatMain: definePlugin({ activate: (sdk) => activateAutoApprove(sdk) }) }
			: {}),
		chatWeb: definePlugin({
			activate(sdk) {
				for (const [id, implementation] of Object.entries(BUILTIN_TOOL_RENDERERS)) {
					sdk.extensions.implement(ToolRenderer, id, implementation);
				}
				implementPermissionAutoAnswer(sdk);
			},
		}),
	});
	if (options.fakeTimers) vi.useFakeTimers();
	let revision = 0;
	const rerender = (next: number | null) =>
		host.view.rerender(
			<KernelProvider kernel={host.renderer} as="kilo.chat">
				{tree(next)}
			</KernelProvider>,
		);
	return {
		...host.view,
		host,
		store,
		/** Applies v2 stream events to the chat. */
		apply: (...events: Parameters<ChatStore["applyBatch"]>[0]) =>
			act(() => store.applyBatch(events)),
		/** Unmounts and remounts the rows, as the transcript does when a row moves. */
		remount: () => {
			revision += 1;
			rerender(revision);
		},
		/** Unmounts the rows, as the transcript does when a row moves. */
		unmount: () => rerender(null),
	};
}

/** `call` still running in a live turn. */
const running = (call: SessionMessageAssistantTool): SessionMessageAssistantTool => ({
	...call,
	state: { status: "running", input: call.state.input as never, metadata: {} },
	time: { created: call.time.created, ran: call.time.created },
});

/** Reasoning the model is still streaming. */
const thinking = (value: string): SessionMessageAssistantReasoning => ({
	type: "reasoning",
	text: value,
	time: { created: nextTime() },
});

/** A model step still streaming `content`. */
const streamingStep = (
	content: SessionMessageAssistant["content"],
	patch: Partial<SessionMessageAssistant> = {},
): SessionMessageAssistant => {
	const step = assistantMessage(content, patch);
	const { finish: _finish, rawFinish: _rawFinish, ...rest } = step;
	return { ...rest, time: { created: step.time.created } };
};

/** A settled turn whose one step ran `content`. */
const settledTurn = (content: SessionMessageAssistant["content"]): SessionMessageInfo[] => [
	userMessage("Go"),
	assistantMessage(content),
];

/** A live turn whose one streaming step holds `content`. */
const liveTurn = (step: SessionMessageAssistant): SessionMessageInfo[] => [userMessage("Go"), step];

/** `call` (running in `step`) finishing with `output`. */
const succeeded = (step: SessionMessageAssistant, call: SessionMessageAssistantTool, output = "") =>
	serverEvent("session.tool.success", {
		sessionID: CHAT,
		assistantMessageID: step.id,
		id: call.id,
		content: [{ type: "text", text: output }],
		metadata: {},
	});

/** `name` starting (and running) as `id` in `step`. */
const called = (
	step: SessionMessageAssistant,
	id: string,
	name: string,
	input: Record<string, unknown>,
) => [
	serverEvent("session.tool.input.started", {
		sessionID: CHAT,
		assistantMessageID: step.id,
		id,
		name,
	}),
	serverEvent("session.tool.called", { sessionID: CHAT, assistantMessageID: step.id, id, input }),
];

const read = (path: string) => tool("read", { path });
const skill = (id: string) => tool("skill", { id });
const shell = (command: string, output = "") => tool("shell", { command }, output);

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("Reading activity subgroup", () => {
	it("renders one read as a single non-collapsible line", async () => {
		const { baseElement, queryByRole } = await show(settledTurn([read("/src/mark.svg")]));

		expect(baseElement.textContent?.trim()).toBe("Read mark.svg");
		expect(queryByRole("button")).toBeNull();
	});

	it("collapses a multi-file read list and lets the user toggle it", async () => {
		const { baseElement, getByRole, getByText, queryByText } = await show(
			settledTurn([read("/src/mark.svg"), read("/src/logo.svg")]),
		);
		const trigger = getByRole("button", { name: "Read 2 files" });

		expect(baseElement.textContent?.trim()).toBe("Read 2 files");
		expect(queryByText("mark.svg")).toBeNull();
		expect(queryByText("logo.svg")).toBeNull();

		fireEvent.click(trigger);
		expect(getByText("mark.svg")).toBeDefined();
		expect(getByText("logo.svg")).toBeDefined();

		fireEvent.click(trigger);
		await waitFor(() => {
			expect(baseElement.textContent?.trim()).toBe("Read 2 files");
			expect(queryByText("mark.svg")).toBeNull();
			expect(queryByText("logo.svg")).toBeNull();
		});
	});

	it("keeps a single running read collapsed when reasoning shares the activity group", async () => {
		const { getByRole } = await show(
			liveTurn(
				streamingStep([reasoning("I will inspect the workspace."), running(read("/src/mark.svg"))]),
			),
			{ running: true },
		);
		const trigger = getByRole("button", { name: "Reading mark.svg" });

		expect(trigger.getAttribute("aria-expanded")).toBe("false");

		fireEvent.click(trigger);

		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
	});

	it("keeps a single running tool collapsed after earlier completed tools", async () => {
		const { getByRole, queryByText } = await show(
			liveTurn(
				streamingStep([read("/src/mark.svg"), running(shell("gh run view --job 104579955735"))]),
			),
			{ running: true },
		);
		const trigger = getByRole("button", { name: /gh run view --job 104579955735/ });

		expect(trigger.getAttribute("aria-expanded")).toBe("false");
		expect(queryByText(/Unknown JSON field/)).toBeNull();
	});
});

describe("Skill activity subgroup", () => {
	it("renders one skill read as a single non-collapsible line", async () => {
		const { baseElement, queryByRole } = await show(settledTurn([skill("write-vitest")]));

		expect(baseElement.textContent?.trim()).toBe("Read Skill write-vitest");
		expect(queryByRole("button")).toBeNull();
	});

	it("collapses multiple skill reads and lets the user toggle them", async () => {
		const { getByRole, getByText, queryByText } = await show(
			settledTurn([skill("write-vitest"), skill("tools")]),
		);
		const trigger = getByRole("button", { name: "Read 2 Skills" });

		expect(queryByText("write-vitest")).toBeNull();
		expect(queryByText("tools")).toBeNull();

		fireEvent.click(trigger);
		expect(getByText("write-vitest")).toBeDefined();
		expect(getByText("tools")).toBeDefined();

		fireEvent.click(trigger);
		await waitFor(() => {
			expect(queryByText("write-vitest")).toBeNull();
			expect(queryByText("tools")).toBeNull();
		});
	});
});

describe("Editing activity subgroup", () => {
	it("renders a multi-file patch as collapsed per-file rows", async () => {
		const patchText = `*** Begin Patch
*** Update File: first.txt
@@
-before
+after
*** Update File: second.txt
@@
-old
+new
*** End Patch`;
		const { container, getByRole, queryByText } = await show(
			settledTurn([tool("patch", { patchText })]),
		);
		fireEvent.click(getByRole("button", { name: "Edited 2 files" }));
		const firstRow = getByRole("button", { name: "Edited first.txt" });

		expect(getByRole("button", { name: "Edited second.txt" })).toBeDefined();
		expect(container.querySelectorAll("diffs-container")).toHaveLength(0);
		expect(queryByText("after")).toBeNull();

		fireEvent.click(firstRow);

		expect(container.querySelectorAll("diffs-container")).toHaveLength(1);
	});
});

describe("Web activity subgroup", () => {
	it("counts web requests across model steps and hidden parts as one subgroup", async () => {
		const { container, getByRole, queryByRole } = await show([
			userMessage("Go"),
			assistantMessage([tool("websearch", { query: "Numba" }), text("")]),
			assistantMessage([tool("webfetch", { url: "https://example.com" })]),
		]);

		expect(container.querySelectorAll('[data-slot="activity-group"]')).toHaveLength(1);
		expect(container.querySelectorAll('[data-slot="activity-subgroup"]')).toHaveLength(1);
		expect(getByRole("button", { name: "2 web requests" })).toBeDefined();
		expect(queryByRole("button", { name: "3 web requests" })).toBeNull();
	});
});

describe("Activity group scrolling", () => {
	const thoughtText = "I am checking the workflow failure.";

	it("keeps solo active thinking expanded", async () => {
		const { findByText, getByRole } = await show(liveTurn(streamingStep([thinking(thoughtText)])), {
			running: true,
		});

		expect(getByRole("button", { name: "Thinking..." }).getAttribute("aria-expanded")).toBe("true");
		expect(await findByText(thoughtText)).toBeDefined();
	});

	it("keeps active thinking expanded after an earlier tool", async () => {
		const { findByText, getByRole } = await show(
			liveTurn(streamingStep([read("/src/mark.svg"), thinking(thoughtText)])),
			{ running: true },
		);

		expect(getByRole("button", { name: "Thinking..." }).getAttribute("aria-expanded")).toBe("true");
		expect(await findByText(thoughtText)).toBeDefined();
	});

	it("hides a finished board read while later thinking streams", async () => {
		const streamed = "I am reasoning through the merged report.";
		const { findByText, getByRole, queryByText } = await show(
			liveTurn(streamingStep([tool("board_read", {}, "No new messages."), thinking(streamed)])),
			{ running: true },
		);

		expect(getByRole("button", { name: "Thinking..." }).getAttribute("aria-expanded")).toBe("true");
		expect(await findByText(streamed)).toBeDefined();
		expect(queryByText("Read agent messages")).toBeNull();
	});
});

describe("Notebooks activity subgroup", () => {
	it("never moves the active subgroup back to an earlier stale-running tool", async () => {
		const create = running(tool("notebooks_create_notebook", {}));
		const connect = running(tool("notebooks_connect_notebook", {}));
		const step = streamingStep([running(read("/src/mark.svg")), create, connect]);
		const { apply, getByRole, getByText } = await show(liveTurn(step), { running: true });
		expect(getByText("Create notebook")).toBeDefined();

		apply(succeeded(step, create), succeeded(step, connect));

		expect(getByRole("button", { name: "Notebook" })).toBeDefined();
		expect(getByText("Create notebook")).toBeDefined();
	});

	it("keeps the completed tool group open briefly, then collapses it", async () => {
		const create = running(tool("notebooks_create_notebook", {}));
		const connect = running(tool("notebooks_connect_notebook", {}));
		const step = streamingStep([read("/src/mark.svg"), create, connect]);
		const { apply, getByRole, getByText, queryByText } = await show(liveTurn(step), {
			running: true,
			fakeTimers: true,
		});

		expect(getByText("Create notebook")).toBeDefined();

		// The session keeps running while the transcript shows "Considering next steps".
		apply(succeeded(step, create), succeeded(step, connect));

		expect(getByText("Create notebook")).toBeDefined();
		expect(queryByText("Read mark.svg")).toBeNull();
		expect(queryByText("Show less")).toBeNull();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1599);
		});
		expect(getByText("Create notebook")).toBeDefined();
		expect(queryByText("Read mark.svg")).toBeNull();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1);
		});
		expect(getByRole("button", { name: /tools used/ })).toBeDefined();
		expect(queryByText("Show less")).toBeNull();
	});

	it("lands a collapse that fell due while the group was unmounted", async () => {
		const create = running(tool("notebooks_create_notebook", {}));
		const connect = running(tool("notebooks_connect_notebook", {}));
		const step = streamingStep([read("/src/mark.svg"), create, connect]);
		const { apply, getByRole, queryByText, remount, unmount } = await show(liveTurn(step), {
			running: true,
			fakeTimers: true,
		});

		apply(succeeded(step, create), succeeded(step, connect));
		unmount();
		await act(async () => {
			await vi.advanceTimersByTimeAsync(5_000);
		});
		remount();

		expect(getByRole("button", { name: /tools used/ }).getAttribute("aria-expanded")).toBe("false");
		expect(queryByText("Create notebook")).toBeNull();
	});

	it("shows notebook tool display names without the notebooks prefix", async () => {
		const { getByRole, getByText, queryByText } = await show(
			settledTurn([tool("notebooks_create_notebook", {}), tool("notebooks_connect_notebook", {})]),
		);
		const trigger = getByRole("button", { name: "Notebook" });

		expect(queryByText("notebooks_create_notebook")).toBeNull();
		expect(queryByText("Create notebook")).toBeNull();

		fireEvent.click(trigger);
		expect(getByText("Create notebook")).toBeDefined();
		expect(getByText("Connect notebook")).toBeDefined();
		expect(queryByText("notebooks_create_notebook")).toBeNull();
		expect(queryByText("notebooks_connect_notebook")).toBeNull();
	});
});

describe("Self-describing solo tool rows", () => {
	it("preserves a manually expanded parent group when its activity subtree remounts", async () => {
		const { getByRole, remount } = await show(
			settledTurn([read("/src/mark.svg"), shell("pnpm test")]),
		);
		const trigger = getByRole("button", { name: "2 tools used" });

		fireEvent.click(trigger);
		expect(trigger.getAttribute("aria-expanded")).toBe("true");

		remount();
		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
	});

	it("keeps a manually expanded streaming parent open when a subgroup joins", async () => {
		const step = streamingStep([read("/src/mark.svg"), running(shell("pnpm test"))]);
		const { apply, getByRole, remount } = await show(liveTurn(step), { running: true });

		fireEvent.click(getByRole("button", { name: "Running pnpm test" }));
		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");

		apply(...called(step, "call_search", "websearch", { query: "Vitest" }));
		remount();
		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
	});

	it("keeps an expanded row from the first subgroup visible when activity advances", async () => {
		const step = streamingStep([shell("pnpm test", "2 passed\n"), running(shell("pnpm lint"))]);
		const { apply, getByRole, getByText, remount } = await show(liveTurn(step), {
			running: true,
		});

		fireEvent.click(getByRole("button", { name: "Ran pnpm test" }));
		expect(getByText(/2 passed/)).toBeDefined();

		apply(...called(step, "call_search", "websearch", { query: "Vitest" }));
		remount();
		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
		expect(getByText(/2 passed/)).toBeDefined();
	});

	it("does not show subgroup disclosures for running tools in an expanded activity group", async () => {
		const { baseElement, getByRole, getByText, queryByRole } = await show(
			liveTurn(
				streamingStep([
					read("/src/mark.svg"),
					running(shell("pnpm lint")),
					running(shell("pnpm test")),
				]),
			),
			{ running: true },
		);

		fireEvent.click(getByRole("button", { name: "Running 2 commands" }));

		expect(baseElement.textContent).toContain("Running 2 commands");
		expect(getByText("pnpm lint")).toBeDefined();
		expect(getByText("pnpm test")).toBeDefined();
		expect(queryByRole("button", { name: "Running 2 commands" })).toBeNull();
	});

	it("does not show a disclosure for a running web subgroup", async () => {
		const { baseElement, queryByRole } = await show(
			liveTurn(streamingStep([running(tool("websearch", { query: "Numba" }))])),
			{ running: true },
		);

		expect(baseElement.textContent).toContain("Browsing the web");
		expect(queryByRole("button")).toBeNull();
	});

	it("keeps a tool running while auto-approve answers its permission request", async () => {
		const search = running(tool("websearch", { query: "Numba" }));
		const step = streamingStep([search]);
		const { apply, baseElement, host, queryByRole } = await show(liveTurn(step), {
			running: true,
			autoApprove: true,
		});
		await vi.waitFor(() =>
			expect(host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)).not.toBeNull(),
		);
		await host.renderer
			.sdkFor("kilo.chat")
			.domainObjects.get(AutoApprove)!
			.methods.setMode({ mode: "auto" });

		// No prompt shows: Auto holds the request, so only the call waits on it.
		apply(
			serverEvent("permission.asked", {
				...permissionRequest(CHAT, {
					action: "websearch",
					source: { type: "tool", messageID: step.id, id: search.id },
				}),
			} as Record<string, unknown>),
		);

		expect(baseElement.textContent).toContain("Browsing the web");
		expect(queryByRole("button")).toBeNull();
	});

	it("keeps parallel command rows spinning without warning icons while auto-approve hides a permission", async () => {
		const first = running(tool("shell", { command: "ls /tmp", description: "List /tmp" }));
		const second = running(tool("shell", { command: "ls /var/tmp", description: "List /var/tmp" }));
		const step = streamingStep([first, second]);
		const { apply, baseElement, host } = await show(liveTurn(step), {
			running: true,
			autoApprove: true,
		});
		await vi.waitFor(() =>
			expect(host.renderer.sdkFor("kilo.chat").domainObjects.get(AutoApprove)).not.toBeNull(),
		);
		await host.renderer
			.sdkFor("kilo.chat")
			.domainObjects.get(AutoApprove)!
			.methods.setMode({ mode: "auto" });

		apply(
			serverEvent("permission.asked", {
				...permissionRequest(CHAT, {
					action: "shell",
					source: { type: "tool", messageID: step.id, id: second.id },
				}),
			} as Record<string, unknown>),
		);

		expect(baseElement.querySelectorAll(".text-warning")).toHaveLength(0);
		expect(baseElement.textContent).toContain("Running 2 commands");
		expect(baseElement.textContent).toContain("RunningList /tmp");
		expect(baseElement.textContent).toContain("RunningList /var/tmp");
		expect(baseElement.textContent).not.toContain("Ran");
	});

	it("marks only the command that owns a visible permission with a warning icon", async () => {
		const first = running(tool("shell", { command: "ls /tmp", description: "List /tmp" }));
		const second = running(tool("shell", { command: "rm -rf /tmp/x", description: "Clean temp" }));
		const step = streamingStep([first, second]);
		const { baseElement } = await show(liveTurn(step), {
			running: true,
			permissions: [
				permissionRequest(CHAT, {
					action: "shell",
					source: { type: "tool", messageID: step.id, id: second.id },
				}),
			],
		});

		expect(baseElement.querySelectorAll(".text-warning")).toHaveLength(1);
		expect(baseElement.textContent).toContain("RunningList /tmp");
		expect(baseElement.textContent).toContain("RunningClean temp");
	});

	it("renders a quiet solo command as a single non-collapsible line", async () => {
		const { baseElement, queryByRole } = await show(settledTurn([shell("pnpm lint")]));

		expect(baseElement.textContent?.trim()).toBe("Ran pnpm lint");
		expect(queryByRole("button")).toBeNull();
	});

	it("keeps a solo command with output expandable", async () => {
		const { getByRole, getByText, queryByText } = await show(
			settledTurn([shell("pnpm test", "2 passed\n")]),
		);

		expect(queryByText(/2 passed/)).toBeNull();
		fireEvent.click(getByRole("button", { name: "Ran pnpm test" }));
		expect(getByText(/2 passed/)).toBeDefined();
	});

	it("expands the tool detail while its permission request is pending", async () => {
		const command = running(shell("pnpm test"));
		const step = streamingStep([command]);
		const { getByRole, getByText } = await show(liveTurn(step), {
			running: true,
			permissions: [
				permissionRequest(CHAT, {
					action: "shell",
					source: { type: "tool", messageID: step.id, id: command.id },
				}),
			],
		});

		expect(getByRole("button", { name: "Running pnpm test" }).getAttribute("aria-expanded")).toBe(
			"true",
		);
		expect(getByText("$ pnpm test")).toBeDefined();
	});

	it("preserves an expanded command when its activity subtree remounts", async () => {
		const { getByRole, getByText, remount } = await show(
			settledTurn([shell("pnpm test", "2 passed\n"), shell("pnpm lint")]),
		);

		fireEvent.click(getByRole("button", { name: "Ran 2 commands" }));
		fireEvent.click(getByRole("button", { name: "Ran pnpm test" }));
		expect(getByText(/2 passed/)).toBeDefined();

		remount();
		expect(getByText(/2 passed/)).toBeDefined();
		expect(getByRole("button", { name: "Ran pnpm test" }).getAttribute("aria-expanded")).toBe(
			"true",
		);
	});
});

describe("Activity group settling", () => {
	it("shows diff counts for an edited summary but not the tools-used summary", async () => {
		const edit = running(
			tool("edit", {
				path: "/src/example.ts",
				oldString: "const before = true;\n",
				newString: "const after = true;\nconst added = true;\n",
			}),
		);
		const step = streamingStep([read("/src/example.ts"), edit]);
		const { apply, getByRole, getByText, queryByText } = await show(liveTurn(step), {
			running: true,
			fakeTimers: true,
		});

		apply(succeeded(step, edit, "Edit applied"));

		expect(getByRole("button", { name: "Edited example.ts" })).toBeDefined();
		expect(getByText("+2")).toBeDefined();
		expect(getByText("-1")).toBeDefined();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1600);
		});

		expect(getByRole("button", { name: "2 tools used" })).toBeDefined();
		expect(queryByText("+2")).toBeNull();
		expect(queryByText("-1")).toBeNull();
	});

	it("holds a finished single tool's label briefly before collapsing to the summary", async () => {
		const command = running(shell("pnpm test"));
		const step = streamingStep([read("/src/mark.svg"), command]);
		const { apply, getByRole, queryByRole } = await show(liveTurn(step), {
			running: true,
			fakeTimers: true,
		});

		expect(getByRole("button", { name: "Running pnpm test" })).toBeDefined();

		// The session keeps running while the transcript shows "Considering next steps".
		apply(succeeded(step, command));

		const settlingTrigger = getByRole("button", { name: "Ran pnpm test" });
		expect(settlingTrigger.getAttribute("aria-expanded")).toBe("false");
		expect(queryByRole("button", { name: /tools used/ })).toBeNull();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1599);
		});
		expect(getByRole("button", { name: "Ran pnpm test" })).toBeDefined();
		expect(queryByRole("button", { name: /tools used/ })).toBeNull();

		await act(async () => {
			await vi.advanceTimersByTimeAsync(1);
		});
		expect(getByRole("button", { name: "2 tools used" })).toBeDefined();
		expect(queryByRole("button", { name: "Ran pnpm test" })).toBeNull();
	});
	it("does not flash expanded terminal output when transitioning from thinking to a solo running command", async () => {
		const step = streamingStep([thinking("Planning the command.")]);
		const { apply, getByRole, getByText, queryByText } = await show(liveTurn(step), {
			running: true,
		});
		expect(getByText("Planning the command.")).toBeDefined();

		// Transition directly from open Thinking to a solo running shell command:
		// the outer collapsible closes over 200ms and must never mount the terminal
		// command/output block inside the closing panel.
		apply(
			serverEvent("session.reasoning.completed", {
				sessionID: CHAT,
				assistantMessageID: step.id,
				index: 0,
			}),
			...called(step, "call_1", "shell", {
				command: "echo hello && sleep 2",
				description: "Print greeting",
			}),
		);

		const groupTrigger = getByRole("button", { name: "Running Print greeting" });
		expect(groupTrigger.getAttribute("aria-expanded")).toBe("false");
		expect(queryByText("$ echo hello && sleep 2")).toBeNull();

		// Manually expanding the group and then the running terminal row still works.
		fireEvent.click(groupTrigger);
		expect(getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(getByRole("button", { name: "Running Print greeting" }));
		expect(getByText("$ echo hello && sleep 2")).toBeDefined();
	});
});
