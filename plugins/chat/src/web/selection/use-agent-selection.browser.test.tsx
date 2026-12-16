import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { OPTIMISTIC_AGENT_CATALOG, type KiloAgentCatalog } from "./agent-catalog";
import { ChatSelections } from "./chat-selections";
import { useAgentSelection } from "./use-agent-selection";

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe("useAgentSelection", () => {
	it("defaults to Code, keeps overrides in memory, and resets to Code", () => {
		const { result } = renderHook(() => useAgentSelection(undefined));

		expect(result.current.agent).toBe("code");

		act(() => result.current.setAgent("plan"));
		expect(result.current.agent).toBe("plan");
		expect(localStorage.length).toBe(0);

		act(() => result.current.resetAgent());
		expect(result.current.agent).toBe("code");
	});

	it("updates the dispatch getter synchronously", () => {
		const { result } = renderHook(() => useAgentSelection(undefined));
		let dispatchedAgent: string | undefined;

		act(() => {
			result.current.setAgent("plan");
			dispatchedAgent = result.current.getAgent();
		});

		expect(dispatchedAgent).toBe("plan");
		expect(result.current.agent).toBe("plan");
	});

	it("restores the selected agent when returning to a chat", () => {
		const { result, rerender } = renderHook(
			({ threadId }: { threadId: string }) => useAgentSelection(undefined, threadId),
			{ initialProps: { threadId: "thread-a" } },
		);

		act(() => result.current.setAgent("plan"));
		rerender({ threadId: "thread-b" });
		expect(result.current.agent).toBe("code");

		rerender({ threadId: "thread-a" });
		expect(result.current.agent).toBe("plan");
	});

	it("hydrates from Kilo while preserving an unsent local override", () => {
		const { result } = renderHook(() => useAgentSelection(undefined, "thread-a"));

		act(() => result.current.hydrateThreadAgent("thread-a", "plan"));
		expect(result.current.agent).toBe("plan");

		act(() => result.current.setAgent("debug"));
		act(() => result.current.hydrateThreadAgent("thread-a", "code"));
		expect(result.current.agent).toBe("debug");
	});

	it("promotes a draft selection when Kilo creates its session", () => {
		const { result, rerender } = renderHook(
			({ threadId }: { threadId: string | undefined }) => useAgentSelection(undefined, threadId),
			{ initialProps: { threadId: undefined as string | undefined } },
		);

		act(() => result.current.setAgent("plan"));
		act(() => result.current.promoteDraftAgent("thread-new"));
		rerender({ threadId: "thread-new" });

		expect(result.current.agent).toBe("plan");
	});

	it("hydrates a promoted reset draft from the Kilo session", () => {
		const { result, rerender } = renderHook(
			({ threadId }: { threadId: string | undefined }) => useAgentSelection(undefined, threadId),
			{ initialProps: { threadId: undefined as string | undefined } },
		);

		act(() => result.current.resetDraftAgent());
		act(() => result.current.promoteDraftAgent("thread-new"));
		rerender({ threadId: "thread-new" });
		act(() => result.current.hydrateThreadAgent("thread-new", "plan"));

		expect(result.current.agent).toBe("plan");
	});

	it("reconciles an optimistic choice against the resolved catalog", () => {
		type Props = { resolved: boolean };
		const { result, rerender } = renderHook(
			({ resolved }: Props) =>
				useAgentSelection(
					resolved
						? {
								agents: OPTIMISTIC_AGENT_CATALOG.agents.filter((entry) => entry.name === "plan"),
							}
						: undefined,
				),
			{ initialProps: { resolved: false } },
		);

		act(() => result.current.setAgent("debug"));
		expect(result.current.agent).toBe("debug");

		rerender({ resolved: true });
		expect(result.current.agent).toBe("plan");
	});

	it("starts an untouched draft on the workspace's default agent", () => {
		type Props = { catalog: KiloAgentCatalog | undefined };
		const { result, rerender } = renderHook(({ catalog }: Props) => useAgentSelection(catalog), {
			initialProps: { catalog: undefined } as Props,
		});
		expect(result.current.agent).toBe("code");

		rerender({ catalog: { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" } });
		expect(result.current.agent).toBe("plan");
		expect(result.current.getAgent()).toBe("plan");

		act(() => result.current.resetDraftAgent());
		expect(result.current.agent).toBe("plan");
		act(() => result.current.resetAgent());
		expect(result.current.agent).toBe("plan");
	});

	it("keeps the person's pick over the workspace's default agent", () => {
		type Props = { catalog: KiloAgentCatalog | undefined };
		const { result, rerender } = renderHook(({ catalog }: Props) => useAgentSelection(catalog), {
			initialProps: { catalog: undefined } as Props,
		});

		act(() => result.current.setAgent("debug"));
		rerender({ catalog: { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" } });

		expect(result.current.agent).toBe("debug");
	});

	it("keeps the agent Kilo saved for a chat over the workspace's default", () => {
		const catalog = { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" };
		const { result } = renderHook(() => useAgentSelection(catalog, "chat-a"));

		act(() => result.current.hydrateThreadAgent("chat-a", "ask"));

		expect(result.current.agent).toBe("ask");
	});

	it("resolves a legacy `build` agent Kilo saved for a chat to `code`", () => {
		const catalog = { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" };
		const { result } = renderHook(() => useAgentSelection(catalog, "chat-a"));

		act(() => result.current.hydrateThreadAgent("chat-a", "build"));

		expect(result.current.agent).toBe("code");
	});

	it("promotes an untouched draft with the workspace's default agent", () => {
		const catalog = { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" };
		const { result, rerender } = renderHook(
			({ threadId }: { threadId: string | undefined }) => useAgentSelection(catalog, threadId),
			{ initialProps: { threadId: undefined as string | undefined } },
		);

		act(() => result.current.promoteDraftAgent("thread-new"));
		rerender({ threadId: "thread-new" });

		expect(result.current.agent).toBe("plan");
	});

	it("hydrates a promoted untouched draft from the Kilo session", () => {
		const catalog = { ...OPTIMISTIC_AGENT_CATALOG, defaultAgent: "plan" };
		const { result, rerender } = renderHook(
			({ threadId }: { threadId: string | undefined }) => useAgentSelection(catalog, threadId),
			{ initialProps: { threadId: undefined as string | undefined } },
		);

		act(() => result.current.promoteDraftAgent("thread-new"));
		rerender({ threadId: "thread-new" });
		act(() => result.current.hydrateThreadAgent("thread-new", "ask"));

		expect(result.current.agent).toBe("ask");
	});

	it("keeps a chat's agent when its pane remounts", () => {
		const chats = new ChatSelections();
		const before = renderHook(() => useAgentSelection(undefined, "chat-a", chats));
		act(() => before.result.current.setAgent("plan"));
		before.unmount();

		const after = renderHook(() => useAgentSelection(undefined, "chat-a", chats));

		expect(after.result.current.agent).toBe("plan");
		expect(after.result.current.getAgent()).toBe("plan");
	});

	it("does not share a draft's agent between panes of one window", () => {
		const chats = new ChatSelections();
		const first = renderHook(() => useAgentSelection(undefined, undefined, chats));
		const second = renderHook(() => useAgentSelection(undefined, undefined, chats));

		act(() => first.result.current.setAgent("plan"));

		expect(second.result.current.agent).toBe("code");
	});
});
