import type {
	PartState,
	ToolCallMessagePartComponent,
	ToolCallMessagePartProps,
	Toolkit,
} from "@assistant-ui/react";
import { memo, type ComponentType, type FC } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { toolWireName } from "@kilo-desktop/plugin-core/contracts";

import {
	McpApp,
	ToolRenderer,
	type ToolCallStatus,
	type ToolCategory,
	type ToolRendererImplementation,
} from "../../contracts";
import { useResolvedToolCallStatus } from "../interactions/PendingInteractionsContext";
import { setHostableMcpApps, type HostableMcpApp } from "../mcp-apps/mcp-app-registry";
import { toToolCallProps, type ToolCallProps } from "./tool-call";
import { setStandaloneToolCalls, type StandaloneToolCall } from "./standalone-tool-calls";
import { getMcpRendererLocalName, setContributedToolCategories } from "./tool-categories";
import { ToolCallFallback } from "./tool-ui-inline";

type RendererContribution = Contribution<typeof ToolRenderer>;

const selectComponent = (implementation: ToolRendererImplementation) => implementation.component;

/**
 * The name Kilo calls a `tools` entry by: a desktop tool's `kilo.core/tool`
 * contribution key (`kilo.terminal/open`) by its wire name, one of
 * Kilo's own tools (`bash`) as it is.
 */
export const toolNameOf = (tool: string): string =>
	tool.includes("/") ? toolWireName(tool) : tool;

/**
 * One tool's renderers, highest priority first: each is rendered inside its
 * own plugin's context and error boundary and handed the rest of the chain as
 * `Original`, ending in the one-line fallback.
 */
function rendererChain(
	contributions: readonly RendererContribution[],
	index = 0,
): ComponentType<ToolCallProps> {
	const contribution = contributions[index];
	if (!contribution) return ToolCallFallback;
	const Original = rendererChain(contributions, index + 1);
	const Rendered: FC<ToolCallProps> = (props) => (
		<RenderContribution
			contribution={contribution}
			props={{ ...props, Original }}
			select={selectComponent}
		/>
	);
	Rendered.displayName = `ToolRenderer(${contribution.key})`;
	return memo(Rendered);
}

function ResolvedToolRenderer({
	Chain,
	part,
}: {
	Chain: ComponentType<ToolCallProps>;
	part: ToolCallMessagePartProps;
}) {
	const status = useResolvedToolCallStatus(part.status, part.toolCallId);
	return <Chain {...toToolCallProps(part, status)} />;
}

/** A chain as the transcript's tool-call part renders it, handed kilo.chat's tool-call shape. */
function partRenderer(Chain: ComponentType<ToolCallProps>): ToolCallMessagePartComponent {
	const Part: ToolCallMessagePartComponent = (part) => (
		<ResolvedToolRenderer Chain={Chain} part={part} />
	);
	Part.displayName = Chain.displayName ?? "ToolRenderer";
	return memo(Part);
}

export type InlineToolCall = (call: ToolCallProps) => boolean;

export interface ContributedTools {
	readonly toolkit: Toolkit;
	readonly categories: ReadonlyMap<string, ToolCategory>;
	/** Which calls stand alone, by tool, as the tool's first renderer says (`isStandalone`). */
	readonly standaloneCalls: ReadonlyMap<string, StandaloneToolCall>;
	/** Renderers matched by local MCP tool name (after `{server}_`), used when no exact `tools` match exists. */
	readonly mcpToolRenderers: ReadonlyMap<string, ToolCallMessagePartComponent>;
	readonly mcpCategories: ReadonlyMap<string, ToolCategory>;
	readonly mcpStandaloneCalls: ReadonlyMap<string, StandaloneToolCall>;
	/** Per-call inline predicates by exact tool name (`inline: true` or `isInline`). */
	readonly inlineCalls: ReadonlyMap<string, InlineToolCall>;
	/** Per-call inline predicates by local MCP tool name (`inline: true` or `isInline`). */
	readonly mcpInlineCalls: ReadonlyMap<string, InlineToolCall>;
}

const ALWAYS_TRUE: StandaloneToolCall = () => true;

let contributedMcpRenderers: ReadonlyMap<string, ToolCallMessagePartComponent> = new Map();
let contributedInlineCalls: ReadonlyMap<string, InlineToolCall> = new Map();
let contributedMcpInlineCalls: ReadonlyMap<string, InlineToolCall> = new Map();
let contributedExactTools: ReadonlySet<string> = new Set();

/** Renderer contributed via `mcpTools` for a tool's local MCP name, when any. */
export function getMcpToolRenderer(toolName: string): ToolCallMessagePartComponent | undefined {
	const local = getMcpRendererLocalName(toolName);
	return local ? contributedMcpRenderers.get(local) : undefined;
}

/** Whether a tool call's contributed renderer draws a self-describing row directly in an expanded activity group. */
export function isInlineToolCallPart(part: PartState | undefined): boolean {
	if (!part || part.type !== "tool-call") return false;
	const isInline = contributedExactTools.has(part.toolName)
		? contributedInlineCalls.get(part.toolName)
		: (() => {
				const local = getMcpRendererLocalName(part.toolName);
				return local ? contributedMcpInlineCalls.get(local) : undefined;
			})();
	if (!isInline) return false;
	try {
		return isInline({
			toolCallId: part.toolCallId,
			toolName: part.toolName,
			args: part.args,
			argsText: part.argsText,
			...(part.result === undefined ? {} : { result: part.result }),
			...(part.isError === undefined ? {} : { isError: part.isError }),
			status: part.status as ToolCallStatus,
		});
	} catch {
		return false;
	}
}

/** The transcript's render-only toolkit from `kilo.chat/tool-renderer` contributions. */
export function buildToolkit(contributions: readonly RendererContribution[]): ContributedTools {
	const byTool = new Map<string, RendererContribution[]>();
	const categories = new Map<string, ToolCategory>();
	const byMcpTool = new Map<string, RendererContribution[]>();
	const mcpCategories = new Map<string, ToolCategory>();
	for (const contribution of contributions) {
		if (!contribution.implementation) continue;
		for (const tool of contribution.metadata.tools.map(toolNameOf)) {
			const chain = byTool.get(tool) ?? [];
			chain.push(contribution);
			byTool.set(tool, chain);
			const category = contribution.metadata.category;
			if (category && !categories.has(tool)) categories.set(tool, category);
		}
		for (const local of contribution.metadata.mcpTools) {
			const chain = byMcpTool.get(local) ?? [];
			chain.push(contribution);
			byMcpTool.set(local, chain);
			const category = contribution.metadata.category;
			if (category && !mcpCategories.has(local)) mcpCategories.set(local, category);
		}
	}
	// Execution stays on the server: these are backend tools with renderers
	// only (not `externalTool()`, which needs the "use generative" compiler).
	const toolkit: Toolkit = {};
	const standaloneCalls = new Map<string, StandaloneToolCall>();
	const inlineCalls = new Map<string, InlineToolCall>();
	for (const [tool, chain] of byTool) {
		const first = chain[0]!;
		toolkit[tool] = {
			type: "backend",
			render: partRenderer(rendererChain(chain)),
			...(first.metadata.standalone ? { display: "standalone" as const } : {}),
		};
		const isStandalone = first.implementation?.isStandalone;
		if (isStandalone) standaloneCalls.set(tool, isStandalone);
		if (first.metadata.inline) {
			inlineCalls.set(tool, ALWAYS_TRUE);
		} else if (first.implementation?.isInline) {
			inlineCalls.set(tool, first.implementation.isInline);
		}
	}
	const mcpToolRenderers = new Map<string, ToolCallMessagePartComponent>();
	const mcpStandaloneCalls = new Map<string, StandaloneToolCall>();
	const mcpInlineCalls = new Map<string, InlineToolCall>();
	for (const [local, chain] of byMcpTool) {
		const first = chain[0]!;
		mcpToolRenderers.set(local, partRenderer(rendererChain(chain)));
		if (first.metadata.standalone) {
			mcpStandaloneCalls.set(local, ALWAYS_TRUE);
		} else if (first.implementation?.isStandalone) {
			mcpStandaloneCalls.set(local, first.implementation.isStandalone);
		}
		if (first.metadata.inline) {
			mcpInlineCalls.set(local, ALWAYS_TRUE);
		} else if (first.implementation?.isInline) {
			mcpInlineCalls.set(local, first.implementation.isInline);
		}
	}
	return {
		toolkit,
		categories,
		standaloneCalls,
		mcpToolRenderers,
		mcpCategories,
		mcpStandaloneCalls,
		inlineCalls,
		mcpInlineCalls,
	};
}

/**
 * The window's tool renderers as the thread's toolkit. Contributed
 * categories, per-call standalone questions, local MCP tool renderers and MCP
 * Apps are window-wide (pure grouping helpers, the fallback tool slot and the
 * patched projection read them), so they are published here too.
 */
export function useContributedToolkit(): Toolkit {
	const renderers = useExtensions(ToolRenderer);
	const apps = useExtensions(McpApp);
	return publishToolkit(renderers, apps);
}

/** The toolkit, publishing its categories, standalone calls, MCP renderers and hostable MCP Apps window-wide on the way. */
function publishToolkit(
	renderers: readonly RendererContribution[],
	apps: readonly Contribution<typeof McpApp>[],
): Toolkit {
	const {
		toolkit,
		categories,
		standaloneCalls,
		mcpToolRenderers,
		mcpCategories,
		mcpStandaloneCalls,
		inlineCalls,
		mcpInlineCalls,
	} = buildToolkit(renderers);
	const exactTools = new Set(Object.keys(toolkit));
	contributedMcpRenderers = mcpToolRenderers;
	contributedInlineCalls = inlineCalls;
	contributedMcpInlineCalls = mcpInlineCalls;
	contributedExactTools = exactTools;
	setContributedToolCategories(categories, mcpCategories);
	setStandaloneToolCalls(standaloneCalls, mcpStandaloneCalls, exactTools);
	setHostableMcpApps(hostableMcpApps(apps));
	return toolkit;
}

export function hostableMcpApps(
	contributions: readonly Contribution<typeof McpApp>[],
): ReadonlyMap<string, HostableMcpApp> {
	const apps = new Map<string, HostableMcpApp>();
	for (const contribution of contributions) {
		for (const tool of contribution.metadata.tools.map(toolNameOf)) {
			if (apps.has(tool)) continue;
			apps.set(tool, {
				resourceUri: contribution.metadata.resourceUri,
				serverId: contribution.metadata.serverId,
				implementation: contribution.implementation,
			});
		}
	}
	return apps;
}
