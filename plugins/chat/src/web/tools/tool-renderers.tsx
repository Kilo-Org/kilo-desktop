import {
	createContext,
	memo,
	useContext,
	type ComponentType,
	type FC,
	type ReactNode,
} from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import { toolWireName } from "@kilo-desktop/plugin-core/contracts";

import {
	McpApp,
	ToolRenderer,
	type ToolCategory,
	type ToolRendererImplementation,
} from "../../contracts";
import {
	isHostableMcpAppTool,
	setHostableMcpApps,
	type HostableMcpApp,
} from "../mcp-apps/mcp-app-registry";
import type { AssistantTool } from "../timeline/timeline-parts";
import type { ToolCallProps } from "./tool-call";
import { setContributedToolCategories } from "./tool-categories";
import { ToolCallFallback } from "./tool-ui-inline";

type RendererContribution = Contribution<typeof ToolRenderer>;

const selectComponent = (implementation: ToolRendererImplementation) => implementation.component;

/**
 * The name Kilo calls a `tools` entry by: a desktop tool's `kilo.core/tool`
 * contribution key (`kilo.terminal/open`) by its wire name, one of
 * Kilo's own tools (`shell`) as it is.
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

/** How the transcript renders one tool's calls. */
export interface ToolRendering {
	readonly Component: ComponentType<ToolCallProps>;
	/** Shown on its own row, outside activity groups and a settled turn's fold. */
	readonly standalone: boolean;
}

export interface ContributedTools {
	readonly renderers: ReadonlyMap<string, ToolRendering>;
	readonly categories: ReadonlyMap<string, ToolCategory>;
}

/** The transcript's tool renderers, by the name Kilo calls each tool, from `kilo.chat/tool-renderer`. */
export function buildToolRenderers(
	contributions: readonly RendererContribution[],
): ContributedTools {
	const byTool = new Map<string, RendererContribution[]>();
	const categories = new Map<string, ToolCategory>();
	for (const contribution of contributions) {
		if (!contribution.implementation) continue;
		for (const tool of contribution.metadata.tools.map(toolNameOf)) {
			const chain = byTool.get(tool) ?? [];
			chain.push(contribution);
			byTool.set(tool, chain);
			const category = contribution.metadata.category;
			if (category && !categories.has(tool)) categories.set(tool, category);
		}
	}
	const renderers = new Map<string, ToolRendering>();
	for (const [tool, chain] of byTool) {
		renderers.set(tool, {
			Component: rendererChain(chain),
			standalone: chain[0]!.metadata.standalone,
		});
	}
	return { renderers, categories };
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

const NO_RENDERERS: ReadonlyMap<string, ToolRendering> = new Map();

const ToolRenderersContext = createContext<ReadonlyMap<string, ToolRendering>>(NO_RENDERERS);

const contributedCache = new WeakMap<
	readonly RendererContribution[],
	WeakMap<readonly Contribution<typeof McpApp>[], ReadonlyMap<string, ToolRendering>>
>();

/**
 * The renderers for the contributions, built once per contribution list.
 * Contributed categories and MCP Apps are window-wide (pure grouping helpers
 * read them), so they are published on the way.
 */
function contributedRenderers(
	renderers: readonly RendererContribution[],
	apps: readonly Contribution<typeof McpApp>[],
): ReadonlyMap<string, ToolRendering> {
	let byApps = contributedCache.get(renderers);
	const cached = byApps?.get(apps);
	if (cached) return cached;
	const built = buildToolRenderers(renderers);
	setContributedToolCategories(built.categories);
	setHostableMcpApps(hostableMcpApps(apps));
	if (!byApps) {
		byApps = new WeakMap();
		contributedCache.set(renderers, byApps);
	}
	byApps.set(apps, built.renderers);
	return built.renderers;
}

/** The window's `kilo.chat/tool-renderer` and `kilo.chat/mcp-app` contributions, for the transcript. */
export function ToolRenderersProvider({ children }: { children: ReactNode }) {
	const renderers = contributedRenderers(useExtensions(ToolRenderer), useExtensions(McpApp));
	return (
		<ToolRenderersContext.Provider value={renderers}>{children}</ToolRenderersContext.Provider>
	);
}

/** How the transcript renders each tool's calls. */
export const useToolRenderers = (): ReadonlyMap<string, ToolRendering> =>
	useContext(ToolRenderersContext);

/**
 * Whether a tool's calls stay on a row of their own: a renderer contributed
 * as standalone, or a hostable MCP App widget.
 */
export const isStandaloneToolIn =
	(renderers: ReadonlyMap<string, ToolRendering>) =>
	(tool: AssistantTool): boolean =>
		renderers.get(tool.name)?.standalone === true || isHostableMcpAppTool(tool.name);
