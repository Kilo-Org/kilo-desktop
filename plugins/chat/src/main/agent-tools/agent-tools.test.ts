import { describe, expect, it } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";
import { Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import { Panes, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	Drafts,
	HTML_RENDER_SYSTEM_PROMPT,
	OPEN_AGENT_TOOL_ID,
	readOpenAgentArgs,
	readStartAgentArgs,
	START_AGENT_TOOL_ID,
} from "../../contracts";
import type { ModelChoices } from "../../shared/agent-models";
import { workSession } from "../../test/fake-work-sessions";
import { bootChatMain, chat } from "../test-boot";
import { MAX_OPEN_AGENT_PANES_PER_CALLER, MAX_PEER_AGENTS_PER_CALLER } from "./index";

const callerContext = (overrides: Partial<ToolCallContext> = {}): ToolCallContext => ({
	chatId: "ses_caller",
	workSessionId: "wses_1",
	workspaceId: "w-app",
	callId: "call_1",
	external: false,
	signal: new AbortController().signal,
	...overrides,
});

function toolOf(
	booted: Awaited<ReturnType<typeof bootChatMain>>,
	id: typeof OPEN_AGENT_TOOL_ID | typeof START_AGENT_TOOL_ID,
) {
	return booted.kernel.kernelSdk.extensions
		.list(Tool)
		.find((candidate) => candidate.key === `kilo.chat/${id}`)!;
}

function modelsState(patch: Partial<ModelChoices> = {}): ModelChoices {
	return {
		ready: true,
		followingAccount: false,
		aiProviders: {
			anthropic: {
				id: "anthropic",
				name: "Anthropic",
				connected: true,
				env: [],
				canDisconnect: true,
			},
			openai: {
				id: "openai",
				name: "OpenAI",
				connected: true,
				env: [],
				canDisconnect: true,
			},
		},
		models: {
			"anthropic/claude-sonnet": {
				aiProviderId: "anthropic",
				modelId: "claude-sonnet",
				name: "Claude Sonnet",
				variants: ["low", "medium", "high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
			},
			"openai/gpt-5": {
				aiProviderId: "openai",
				modelId: "gpt-5",
				name: "GPT-5",
				variants: ["low", "high"],
				attachments: true,
				reasoning: true,
				free: false,
				byok: false,
			},
		},
		defaults: {},
		preferences: {
			byAgent: {},
			variants: {},
			recent: [],
			favorites: [],
			autoFreeModels: true,
		},
		gatewayCatalog: { details: [], fetchedAt: null },
		...patch,
	};
}

describe("peer agent lenient arg readers", () => {
	it("extracts valid fields even when another optional field is malformed", () => {
		expect(
			readStartAgentArgs({
				prompt: "Audit migrations",
				title: " ".repeat(5),
				placement: "invalid",
				activate: true,
				agent: "architect",
				model: "opus 4.6",
				provider: "anthropic",
				variant: "high",
			}),
		).toEqual({
			prompt: "Audit migrations",
			activate: true,
			agent: "architect",
			model: "opus 4.6",
			provider: "anthropic",
			variant: "high",
		});
		expect(readOpenAgentArgs({ title: "Notes", placement: "bogus" })).toEqual({ title: "Notes" });
		expect(readStartAgentArgs(null)).toBeUndefined();
	});
});

describe("kilo.chat/open_agent", () => {
	it("opens a new agent pane in a side-by-side group by default", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const contribution = toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ title: "Docs helper" });

		const result = await contribution.implementation!.run(input, callerContext());

		expect(result).toEqual({
			workSessionId: "wses_1",
			paneId: expect.any(String),
			title: "Docs helper",
			placement: "group",
		});
		expect(booted.workSessions!.calls.open).toHaveBeenCalledWith(
			expect.objectContaining({
				workSessionId: "wses_1",
				kind: AGENT_PANE_KIND,
				title: "Docs helper",
				placement: "group",
			}),
		);
		expect(booted.core.prompts).toEqual([]);
	});

	it("supports opening as a tab in the active group and pre-fills a per-pane draft before opening", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const drafts = booted.chatSdk.domainObjects.get(Drafts)!;
		let draftSeenWhenPaneOpened: string | undefined;
		booted.workSessions!.calls.open.mockImplementation((openInput) => {
			draftSeenWhenPaneOpened =
				openInput.paneId !== undefined
					? drafts.getState().drafts[openInput.workSessionId]?.panes?.[openInput.paneId]
					: undefined;
		});
		const contribution = toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			draft: "Review the migration script",
			placement: "tab",
		});

		const result = (await contribution.implementation!.run(input, callerContext())) as {
			paneId: string;
		};

		expect(draftSeenWhenPaneOpened).toBe("Review the migration script");
		expect(drafts.getState().drafts.wses_1?.panes?.[result.paneId]).toBe(
			"Review the migration script",
		);
		expect(booted.workSessions!.calls.open).toHaveBeenCalledWith(
			expect.objectContaining({
				workSessionId: "wses_1",
				paneId: result.paneId,
				kind: AGENT_PANE_KIND,
				placement: "tab",
			}),
		);
	});

	it("clears the pre-filled draft when opening the pane fails", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		booted.workSessions!.calls.open.mockImplementation(() => {
			throw new KernelError("INTERNAL", "layout locked");
		});
		const contribution = toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ draft: "Temporary text" });

		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			"layout locked",
		);
		expect(booted.chatSdk.domainObjects.get(Drafts)!.getState().drafts).toEqual({});
	});

	it("enforces the per-caller open pane cap concurrently and frees slots when panes close", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const openTool = toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = openTool.implementation!.input.parse({ title: "Extra tab" });

		const settled = await Promise.allSettled(
			Array.from({ length: MAX_OPEN_AGENT_PANES_PER_CALLER + 2 }, () =>
				openTool.implementation!.run(input, callerContext()),
			),
		);
		const fulfilled = settled.filter(
			(entry): entry is PromiseFulfilledResult<{ paneId: string }> => entry.status === "fulfilled",
		);
		const rejected = settled.filter(
			(entry): entry is PromiseRejectedResult => entry.status === "rejected",
		);
		expect(fulfilled).toHaveLength(MAX_OPEN_AGENT_PANES_PER_CALLER);
		expect(rejected).toHaveLength(2);
		expect(String(rejected[0]!.reason)).toMatch(/at most/i);

		const panes = booted.kernel.kernelSdk.domainObjects.get(Panes)!;
		await panes.methods.close({ workSessionId: "wses_1", paneId: fulfilled[0]!.value.paneId });
		await expect(openTool.implementation!.run(input, callerContext())).resolves.toMatchObject({
			paneId: expect.any(String),
		});
	});

	it("fails closed for missing, unknown, subagent, or agent-spawned callers and unavailable panes", async () => {
		const booted = await bootChatMain({
			chats: [
				chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" }),
				chat("ses_subagent", {
					parentId: "ses_caller",
					workSessionId: "wses_1",
					workspaceId: "w-app",
				}),
			],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const openTool = toolOf(booted, OPEN_AGENT_TOOL_ID);
		const startTool = toolOf(booted, START_AGENT_TOOL_ID);
		const openInput = openTool.implementation!.input.parse({});

		await expect(
			openTool.implementation!.run(openInput, callerContext({ workSessionId: null, chatId: null })),
		).rejects.toThrow(/originating Kilo chat session/i);
		await expect(
			openTool.implementation!.run(openInput, callerContext({ chatId: "ses_unpublished" })),
		).rejects.toThrow(/not yet available/i);
		await expect(
			openTool.implementation!.run(openInput, callerContext({ chatId: "ses_subagent" })),
		).rejects.toThrow(/subagent/i);

		const created = (await startTool.implementation!.run(
			startTool.implementation!.input.parse({ prompt: "Help" }),
			callerContext(),
		)) as { chatId: string };
		await expect(
			openTool.implementation!.run(openInput, callerContext({ chatId: created.chatId })),
		).rejects.toThrow(/another agent/i);

		const withoutPanes = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: null,
		});
		const noPanesTool = toolOf(withoutPanes, OPEN_AGENT_TOOL_ID);
		await expect(noPanesTool.implementation!.run(openInput, callerContext())).rejects.toThrow(
			/panes are unavailable/i,
		);
	});
});

describe("kilo.chat/start_agent", () => {
	it("creates a peer chat, opens its agent pane in a group without stealing focus, and prompts with full system instructions", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		booted.core.chatConfigResult = {
			instructions: ["Use the project conda env."],
			disableTools: [],
			permissions: [],
		};
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			title: "Test suite",
			prompt: "Run the unit tests and report failures.",
		});

		const result = await contribution.implementation!.run(input, callerContext());

		expect(result).toEqual({
			workSessionId: "wses_1",
			paneId: expect.any(String),
			chatId: "ses_created_1",
			title: "Test suite",
			placement: "group",
		});
		expect(booted.workSessions!.calls.createChat).toHaveBeenCalledWith(
			expect.objectContaining({ id: "wses_1", title: "Test suite" }),
		);
		expect(booted.workSessions!.calls.open).toHaveBeenCalledWith(
			expect.objectContaining({
				workSessionId: "wses_1",
				kind: AGENT_PANE_KIND,
				title: "Test suite",
				object: chatPaneObject("ses_created_1"),
				placement: "group",
				activate: false,
			}),
		);
		expect(booted.core.chatConfigCalls).toEqual([
			{
				chatId: "ses_created_1",
				workSessionId: "wses_1",
				workspaceId: "w-app",
				directory: "/projects/app",
			},
		]);
		expect(booted.core.prompts).toHaveLength(1);
		const sent = booted.core.prompts[0]!;
		expect(sent.chatId).toBe("ses_created_1");
		expect(sent.parts).toEqual([{ type: "text", text: "Run the unit tests and report failures." }]);
		expect(sent.system).toContain('Primary folder (default working directory): "/projects/app"');
		expect(sent.system).toContain('Additional workspace folder: "/projects/lib"');
		expect(sent.system).toContain(HTML_RENDER_SYSTEM_PROMPT);
		expect(sent.system).toContain("Use the project conda env.");
	});

	it("resolves informal model, provider, and variant requests and returns the resolved model", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState(),
		});
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			prompt: "Write benchmarks.",
			model: "gpt5",
			provider: "OpenAI",
			variant: "HIGH",
		});

		const result = await contribution.implementation!.run(input, callerContext());

		expect(result).toMatchObject({
			chatId: "ses_created_1",
			model: {
				aiProviderId: "openai",
				modelId: "gpt-5",
				name: "GPT-5",
				variant: "high",
			},
		});
		expect(booted.workSessions!.calls.createChat).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "wses_1",
				model: { aiProviderId: "openai", modelId: "gpt-5", variant: "high" },
			}),
		);
		expect(booted.core.prompts[0]).toMatchObject({
			chatId: "ses_created_1",
			model: { aiProviderId: "openai", modelId: "gpt-5", variant: "high" },
		});

		await expect(
			contribution.implementation!.run(
				contribution.implementation!.input.parse({ prompt: "Fail", model: "nonexistent-99" }),
				callerContext(),
			),
		).rejects.toThrow(/No available model matched "nonexistent-99"/);
	});

	it("prioritizes preferred over byAgent, falls through stale/disconnected entries, and preserves preferred.variant when agent variant is empty", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				preferences: {
					preferred: { aiProviderId: "anthropic", modelId: "claude-sonnet", variant: "high" },
					byAgent: {
						architect: { aiProviderId: "openai", modelId: "gpt-5" },
					},
					variants: {
						"architect/anthropic/claude-sonnet": "",
					},
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			prompt: "Design the migration.",
			agent: "architect",
			placement: "tab",
			activate: true,
		});

		await contribution.implementation!.run(input, callerContext());

		expect(booted.workSessions!.calls.createChat).toHaveBeenCalledWith(
			expect.objectContaining({ id: "wses_1", agent: "architect" }),
		);
		expect(booted.workSessions!.calls.open).toHaveBeenCalledWith(
			expect.objectContaining({ placement: "tab", activate: true }),
		);
		expect(booted.core.prompts[0]).toMatchObject({
			chatId: "ses_created_1",
			agent: "architect",
			model: { aiProviderId: "anthropic", modelId: "claude-sonnet", variant: "high" },
		});
	});

	it("falls through a disconnected preferred model to a connected byAgent model and skips disconnected providers", async () => {
		const withFallthrough = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				aiProviders: {
					anthropic: {
						id: "anthropic",
						name: "Anthropic",
						connected: false,
						env: [],
						canDisconnect: true,
					},
					openai: {
						id: "openai",
						name: "OpenAI",
						connected: true,
						env: [],
						canDisconnect: true,
					},
				},
				preferences: {
					preferred: { aiProviderId: "anthropic", modelId: "claude-sonnet", variant: "high" },
					byAgent: {
						architect: { aiProviderId: "openai", modelId: "gpt-5" },
					},
					variants: { "architect/openai/gpt-5": "low" },
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const fallthroughTool = toolOf(withFallthrough, START_AGENT_TOOL_ID);
		await fallthroughTool.implementation!.run(
			fallthroughTool.implementation!.input.parse({ prompt: "Check logs.", agent: "architect" }),
			callerContext(),
		);
		expect(withFallthrough.core.prompts[0]!.model).toEqual({
			aiProviderId: "openai",
			modelId: "gpt-5",
			variant: "low",
		});

		const withGone = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				preferences: {
					byAgent: {},
					preferred: { aiProviderId: "openai", modelId: "gone-model", variant: "medium" },
					variants: {},
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const goneTool = toolOf(withGone, START_AGENT_TOOL_ID);
		await goneTool.implementation!.run(
			goneTool.implementation!.input.parse({ prompt: "Check logs." }),
			callerContext(),
		);
		expect(withGone.core.prompts[0]!.model).toBeUndefined();
	});

	it("fails closed for unpublished or subagent callers and prevents spawned chats from recursively spawning", async () => {
		const booted = await bootChatMain({
			chats: [
				chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" }),
				chat("ses_subagent", {
					parentId: "ses_caller",
					workSessionId: "wses_1",
					workspaceId: "w-app",
				}),
			],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Help out." });

		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: "ses_unpublished" })),
		).rejects.toThrow(/not yet available/i);
		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: "ses_subagent" })),
		).rejects.toThrow(/subagent/i);

		const created = (await contribution.implementation!.run(input, callerContext())) as {
			chatId: string;
		};
		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: created.chatId })),
		).rejects.toThrow(/another agent/i);
	});

	it("enforces the per-caller fan-out cap across concurrent calls and frees slots when spawned chats are deleted", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Parallel task" });

		const settled = await Promise.allSettled(
			Array.from({ length: MAX_PEER_AGENTS_PER_CALLER + 2 }, () =>
				contribution.implementation!.run(input, callerContext()),
			),
		);
		const fulfilled = settled.filter(
			(entry): entry is PromiseFulfilledResult<{ chatId: string }> => entry.status === "fulfilled",
		);
		const rejected = settled.filter(
			(entry): entry is PromiseRejectedResult => entry.status === "rejected",
		);
		expect(fulfilled).toHaveLength(MAX_PEER_AGENTS_PER_CALLER);
		expect(rejected).toHaveLength(2);
		expect(String(rejected[0]!.reason)).toMatch(/at most/i);

		// A subsequent call still sees all 5 active children (no Set overwrite).
		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			/at most/i,
		);

		booted.core.remove(fulfilled[0]!.value.chatId);
		await expect(contribution.implementation!.run(input, callerContext())).resolves.toMatchObject({
			chatId: expect.any(String),
		});
	});

	it("cleans up the opened pane and created chat when prompting fails, and keeps the recursion guard if delete fails", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		booted.core.failPrompts = true;
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Will fail" });

		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			"model unavailable",
		);
		expect(booted.workSessions!.panesOf("wses_1").panes.map((pane) => pane.object)).toEqual([
			chatPaneObject("ses_caller"),
		]);
		expect(booted.core.deletes).toEqual(["ses_created_1"]);

		// When Chats.delete fails during rollback, the orphaned chat remains guarded.
		booted.core.failDeletes = true;
		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			"model unavailable",
		);
		booted.core.failPrompts = false;
		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: "ses_created_2" })),
		).rejects.toThrow(/another agent/i);
	});

	describe("in another session", () => {
		const bootWithSessions = () =>
			bootChatMain({
				chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
				workSessions: {
					workSessions: [
						workSession({ id: "wses_1", chatIds: ["ses_caller"] }),
						workSession({
							id: "wses_own",
							createdByChatId: "ses_caller",
							directory: "/projects/app/.kilo/worktrees/own",
							branch: "kilo/own",
						}),
						workSession({ id: "wses_person" }),
						workSession({ id: "wses_other", createdByChatId: "ses_other" }),
						workSession({ id: "wses_archived", createdByChatId: "ses_caller", archived: true }),
					],
				},
			});

		it("starts the agent in a session the caller created, working in its directory", async () => {
			const booted = await bootWithSessions();
			const tool = toolOf(booted, START_AGENT_TOOL_ID).implementation!;

			const result = (await tool.run(
				tool.input.parse({ prompt: "Fix the login bug.", workSessionId: "wses_own" }),
				callerContext(),
			)) as { chatId: string };

			expect(result).toMatchObject({ workSessionId: "wses_own" });
			expect(booted.workSessions!.panesOf("wses_own").panes.map((pane) => pane.object)).toEqual([
				chatPaneObject(result.chatId),
			]);
			expect(booted.core.chatConfigCalls[0]).toMatchObject({
				workSessionId: "wses_own",
				directory: "/projects/app/.kilo/worktrees/own",
			});
			expect(booted.core.prompts[0]!.chatId).toBe(result.chatId);
			expect(
				booted.workSessions!.workSessions().state.workSessions.find(({ id }) => id === "wses_own")
					?.agentStartedChats,
			).toEqual({ [result.chatId]: "ses_caller" });
		});

		it("shows the session when asked to activate the agent's tab there, and only then", async () => {
			const booted = await bootWithSessions();
			const tool = toolOf(booted, START_AGENT_TOOL_ID).implementation!;
			const shown: string[] = [];
			booted.kernel.kernelSdk.domainObjects
				.get(WorkSessions)!
				.on("open-requested", ({ workSessionId }) => shown.push(workSessionId));
			const start = (input: object) =>
				tool.run(tool.input.parse({ prompt: "Hi", ...input }), callerContext());

			await start({ workSessionId: "wses_own" });
			await start({ activate: true });
			expect(shown).toEqual([]);

			await start({ workSessionId: "wses_own", activate: true });
			expect(shown).toEqual(["wses_own"]);
		});

		it("refuses sessions the caller didn't create, and archived ones", async () => {
			const booted = await bootWithSessions();
			const tool = toolOf(booted, START_AGENT_TOOL_ID).implementation!;
			const startIn = (workSessionId: string) =>
				tool.run(tool.input.parse({ prompt: "Hi", workSessionId }), callerContext());

			await expect(startIn("wses_person")).rejects.toThrow(/didn't create/i);
			await expect(startIn("wses_other")).rejects.toThrow(/didn't create/i);
			await expect(startIn("wses_gone")).rejects.toThrow(/didn't create/i);
			await expect(startIn("wses_archived")).rejects.toThrow(/archived/i);
			expect(booted.workSessions!.calls.createChat).not.toHaveBeenCalled();
		});
	});

	it("keeps an agent-started chat from starting more after a restart", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_started", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: {
				workSessions: [
					workSession({
						id: "wses_1",
						chatIds: ["ses_started"],
						agentStartedChats: { ses_started: "ses_caller" },
					}),
				],
			},
		});
		const tool = toolOf(booted, START_AGENT_TOOL_ID).implementation!;

		await expect(
			tool.run(tool.input.parse({ prompt: "Hi" }), callerContext({ chatId: "ses_started" })),
		).rejects.toThrow(/another agent/i);
	});

	it("rejects missing caller context or unavailable services", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: null,
		});
		const contribution = toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Hi" });

		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: null, workSessionId: null })),
		).rejects.toThrow(/originating Kilo chat session/i);
		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			/unavailable/i,
		);
	});
});
