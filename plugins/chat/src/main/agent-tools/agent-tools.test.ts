import { describe, expect, it } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";
import { Tool, type ModelsState, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	Drafts,
	HTML_RENDER_SYSTEM_PROMPT,
	LIST_MODELS_TOOL_ID,
	OPEN_AGENT_TOOL_ID,
	START_AGENT_TOOL_ID,
} from "../../contracts";
import { workSession } from "../../test/fake-work-sessions";
import { bootChatMain, chat } from "../test-boot";

const callerContext = (overrides: Partial<ToolCallContext> = {}): ToolCallContext => ({
	chatId: "ses_caller",
	workSessionId: "wses_1",
	workspaceId: "w-app",
	callId: "call_1",
	external: false,
	signal: new AbortController().signal,
	...overrides,
});

async function toolOf(
	booted: Awaited<ReturnType<typeof bootChatMain>>,
	id: typeof LIST_MODELS_TOOL_ID | typeof OPEN_AGENT_TOOL_ID | typeof START_AGENT_TOOL_ID,
) {
	return booted.kernel.kernelSdk.extensions
		.list(Tool)
		.find((candidate) => candidate.key === `kilo.chat/${id}`)!;
}

describe("kilo.chat/list_models", () => {
	it("returns matching connected models and their reasoning variants from kilo.core/models", async () => {
		const booted = await bootChatMain({
			models: modelsState({
				models: {
					"anthropic/claude-sonnet": {
						aiProviderId: "anthropic",
						modelId: "claude-sonnet",
						name: "Claude Sonnet",
						variants: ["high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
					"kilo/anthropic/claude-opus-4-6": {
						aiProviderId: "kilo",
						modelId: "anthropic/claude-opus-4-6",
						name: "Claude Opus 4.6",
						variants: ["low", "medium", "high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
				},
			}),
		});
		const contribution = await toolOf(booted, LIST_MODELS_TOOL_ID);
		const result = await contribution.implementation!.run(
			contribution.implementation!.input.parse({ query: "opus" }),
			callerContext(),
		);
		expect(result).toEqual({
			ready: true,
			models: [
				{
					model: "kilo/anthropic/claude-opus-4-6",
					aiProviderId: "kilo",
					modelId: "anthropic/claude-opus-4-6",
					name: "Claude Opus 4.6",
					variants: ["low", "medium", "high"],
					reasoning: true,
					free: false,
				},
			],
			total: 1,
			truncated: false,
		});
	});
});

describe("kilo.chat/open_agent", () => {
	it("opens a new agent pane in a side-by-side group by default", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		const contribution = await toolOf(booted, OPEN_AGENT_TOOL_ID);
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
		const contribution = await toolOf(booted, OPEN_AGENT_TOOL_ID);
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

	it("clears the pre-filled draft and selection when opening the pane fails", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState(),
		});
		booted.workSessions!.calls.open.mockImplementation(() => {
			throw new KernelError("INTERNAL", "layout locked");
		});
		const contribution = await toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			draft: "Temporary text",
			agent: "architect",
			model: "sonnet",
			variant: "high",
		});

		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			"layout locked",
		);
		expect(booted.chatSdk.domainObjects.get(Drafts)!.getState().drafts).toEqual({});
	});

	it("pre-selects a requested model, variant, and agent on the opened draft pane before opening", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				models: {
					"anthropic/claude-sonnet": {
						aiProviderId: "anthropic",
						modelId: "claude-sonnet",
						name: "Claude Sonnet",
						variants: ["high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
					"openai/gpt-5.4": {
						aiProviderId: "openai",
						modelId: "gpt-5.4",
						name: "GPT-5.4",
						variants: ["low", "high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
				},
			}),
		});
		const drafts = booted.chatSdk.domainObjects.get(Drafts)!;
		let selectionSeenWhenPaneOpened: unknown;
		booted.workSessions!.calls.open.mockImplementation((openInput) => {
			selectionSeenWhenPaneOpened =
				openInput.paneId !== undefined
					? drafts.getState().drafts[openInput.workSessionId]?.paneSelections?.[openInput.paneId]
					: undefined;
		});
		const contribution = await toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			title: "GPT review",
			agent: "architect",
			model: "gpt5.4",
			variant: "high",
		});

		const result = await contribution.implementation!.run(input, callerContext());

		expect(selectionSeenWhenPaneOpened).toEqual({
			agent: "architect",
			model: { aiProviderId: "openai", modelId: "gpt-5.4", variant: "high" },
		});
		expect(result).toEqual({
			workSessionId: "wses_1",
			paneId: expect.any(String),
			title: "GPT review",
			placement: "group",
			model: {
				aiProviderId: "openai",
				modelId: "gpt-5.4",
				name: "GPT-5.4",
				variant: "high",
			},
		});
	});

	it("rejects calls without a work session or when panes are unavailable", async () => {
		const booted = await bootChatMain({ workSessions: null });
		const contribution = await toolOf(booted, OPEN_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({});

		await expect(
			contribution.implementation!.run(input, callerContext({ workSessionId: null, chatId: null })),
		).rejects.toThrow(/originating Kilo chat session/i);
		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			/panes are unavailable/i,
		);
	});
});

function modelsState(patch: Partial<ModelsState> = {}): ModelsState {
	return {
		ready: true,
		followingAccount: false,
		aiProviders: {},
		models: {
			"anthropic/claude-sonnet": {
				aiProviderId: "anthropic",
				modelId: "claude-sonnet",
				name: "Claude Sonnet",
				variants: ["high"],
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
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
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

	it("passes agent, tab placement, activate, and the user's preferred available model", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				preferences: {
					byAgent: {
						architect: { aiProviderId: "anthropic", modelId: "claude-sonnet" },
					},
					variants: { "architect/anthropic/claude-sonnet": "high" },
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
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

	it("uses the global preferred model when available and ignores unavailable models", async () => {
		const withAvailable = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				preferences: {
					byAgent: {},
					preferred: { aiProviderId: "anthropic", modelId: "claude-sonnet", variant: "high" },
					variants: {},
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const availableTool = await toolOf(withAvailable, START_AGENT_TOOL_ID);
		await availableTool.implementation!.run(
			availableTool.implementation!.input.parse({ prompt: "Check logs." }),
			callerContext(),
		);
		expect(withAvailable.core.prompts[0]!.model).toEqual({
			aiProviderId: "anthropic",
			modelId: "claude-sonnet",
			variant: "high",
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
		const goneTool = await toolOf(withGone, START_AGENT_TOOL_ID);
		await goneTool.implementation!.run(
			goneTool.implementation!.input.parse({ prompt: "Check logs." }),
			callerContext(),
		);
		expect(withGone.core.prompts[0]!.model).toBeUndefined();
	});

	it("respects an explicit model, provider, and variant over the user's preferred model", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState({
				models: {
					"anthropic/claude-sonnet": {
						aiProviderId: "anthropic",
						modelId: "claude-sonnet",
						name: "Claude Sonnet",
						variants: ["high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
					"openai/gpt-5.4": {
						aiProviderId: "openai",
						modelId: "gpt-5.4",
						name: "GPT-5.4",
						variants: ["low", "high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
				},
				preferences: {
					byAgent: {},
					preferred: { aiProviderId: "anthropic", modelId: "claude-sonnet", variant: "high" },
					variants: {},
					recent: [],
					favorites: [],
					autoFreeModels: true,
				},
			}),
		});
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			prompt: "Review the diff.",
			model: "gpt 5.4",
			variant: "low",
		});

		const result = await contribution.implementation!.run(input, callerContext());

		expect(result).toEqual({
			workSessionId: "wses_1",
			paneId: expect.any(String),
			chatId: "ses_created_1",
			title: "Agent",
			placement: "group",
			model: {
				aiProviderId: "openai",
				modelId: "gpt-5.4",
				name: "GPT-5.4",
				variant: "low",
			},
		});
		expect(booted.workSessions!.calls.createChat).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "wses_1",
				model: { aiProviderId: "openai", modelId: "gpt-5.4", variant: "low" },
			}),
		);
		expect(booted.core.prompts[0]).toMatchObject({
			chatId: "ses_created_1",
			model: { aiProviderId: "openai", modelId: "gpt-5.4", variant: "low" },
		});
	});

	it("rejects an unknown explicit model without creating a chat or opening a pane", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
			models: modelsState(),
		});
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({
			prompt: "Review the diff.",
			model: "does-not-exist",
		});

		booted.workSessions!.calls.open.mockClear();

		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			/No available model matched "does-not-exist"/i,
		);
		expect(booted.workSessions!.calls.createChat).not.toHaveBeenCalled();
		expect(booted.workSessions!.calls.open).not.toHaveBeenCalled();
		expect(booted.core.prompts).toEqual([]);
	});

	it("rejects calls from subagents and prevents agent-spawned chats from recursively spawning more", async () => {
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
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Help out." });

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

	it("cleans up the opened pane and created chat when prompting fails", async () => {
		const booted = await bootChatMain({
			chats: [chat("ses_caller", { workSessionId: "wses_1", workspaceId: "w-app" })],
			workSessions: { workSessions: [workSession({ id: "wses_1", chatIds: ["ses_caller"] })] },
		});
		booted.core.failPrompts = true;
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Will fail" });

		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			"model unavailable",
		);
		expect(booted.workSessions!.panesOf("wses_1").panes.map((pane) => pane.object)).toEqual([
			chatPaneObject("ses_caller"),
		]);
		expect(booted.core.deletes).toEqual(["ses_created_1"]);
	});

	it("rejects missing caller context or unavailable services", async () => {
		const booted = await bootChatMain({ workSessions: null });
		const contribution = await toolOf(booted, START_AGENT_TOOL_ID);
		const input = contribution.implementation!.input.parse({ prompt: "Hi" });

		await expect(
			contribution.implementation!.run(input, callerContext({ chatId: null, workSessionId: null })),
		).rejects.toThrow(/originating Kilo chat session/i);
		await expect(contribution.implementation!.run(input, callerContext())).rejects.toThrow(
			/unavailable/i,
		);
	});
});
