import { z } from "zod";

export const marketplaceTypeSchema = z.enum(["agent", "skill", "mcp"]);
export type MarketplaceType = z.infer<typeof marketplaceTypeSchema>;

export const marketplaceScopeSchema = z.enum(["global", "workspace"]);
export type MarketplaceScope = z.infer<typeof marketplaceScopeSchema>;

export const mcpParameterSchema = z.object({
	name: z.string().min(1),
	key: z.string().min(1),
	placeholder: z.string().optional(),
	optional: z.boolean().optional(),
});
export type McpParameter = z.infer<typeof mcpParameterSchema>;

export const mcpMethodSchema = z.object({
	name: z.string().min(1),
	content: z.string().min(1),
	parameters: z.array(mcpParameterSchema).optional(),
	prerequisites: z.array(z.string()).optional(),
});
export type McpMethod = z.infer<typeof mcpMethodSchema>;

const itemBase = {
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string(),
	category: z.string().min(1),
	author: z.string().optional(),
	authorUrl: z.url().optional(),
	prerequisites: z.array(z.string()).optional(),
};

export const agentMarketplaceItemSchema = z.object({
	...itemBase,
	type: z.literal("agent"),
	content: z.object({
		mode: z.enum(["primary", "subagent", "all"]),
		description: z.string(),
		prompt: z.string(),
		options: z.record(z.string(), z.unknown()).optional(),
		permission: z.record(z.string(), z.unknown()).optional(),
	}),
});
export type AgentMarketplaceItem = z.infer<typeof agentMarketplaceItemSchema>;

export const skillMarketplaceItemSchema = z.object({
	...itemBase,
	type: z.literal("skill"),
	content: z.url(),
	githubUrl: z.url(),
});
export type SkillMarketplaceItem = z.infer<typeof skillMarketplaceItemSchema>;

export const mcpMarketplaceItemSchema = z.object({
	...itemBase,
	type: z.literal("mcp"),
	url: z.url(),
	content: z.union([z.string().min(1), z.array(mcpMethodSchema).min(1)]),
	parameters: z.array(mcpParameterSchema).optional(),
});
export type McpMarketplaceItem = z.infer<typeof mcpMarketplaceItemSchema>;

export const marketplaceItemSchema = z.discriminatedUnion("type", [
	agentMarketplaceItemSchema,
	skillMarketplaceItemSchema,
	mcpMarketplaceItemSchema,
]);
export type MarketplaceItem = z.infer<typeof marketplaceItemSchema>;

export const marketplaceItemRefSchema = z.object({
	type: marketplaceTypeSchema,
	id: z.string().min(1),
});
export type MarketplaceItemRef = z.infer<typeof marketplaceItemRefSchema>;

export const marketplaceTargetSchema = z.object({
	id: z.string().min(1),
	name: z.string().min(1),
	directory: z.string().min(1),
	color: z.string().optional(),
});
export type MarketplaceTarget = z.infer<typeof marketplaceTargetSchema>;

export const marketplaceInstalledSchema = marketplaceItemRefSchema.extend({
	scope: marketplaceScopeSchema,
	workspaceId: z.string().optional(),
	name: z.string().optional(),
	description: z.string().optional(),
	category: z.string().optional(),
	installedIn: z.string().optional(),
	url: z.url().optional(),
});
export type MarketplaceInstalled = z.infer<typeof marketplaceInstalledSchema>;

export const marketplaceIncludedItemSchema = z.object({
	type: marketplaceTypeSchema,
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string(),
	category: z.string().min(1),
	installedIn: z.string().min(1),
});
export type MarketplaceIncludedItem = z.infer<typeof marketplaceIncludedItemSchema>;

export const marketplaceMcpTransportSchema = z.enum(["remote", "local", "unknown"]);
export type MarketplaceMcpTransport = z.infer<typeof marketplaceMcpTransportSchema>;

export const marketplaceMcpStatusSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("connected") }),
	z.object({ status: z.literal("disabled") }),
	z.object({ status: z.literal("needs_auth") }),
	z.object({ status: z.literal("failed"), error: z.string() }),
	z.object({ status: z.literal("needs_client_registration"), error: z.string() }),
]);
export type MarketplaceMcpStatus = z.infer<typeof marketplaceMcpStatusSchema>;

export const marketplaceSnapshotSchema = z.object({
	items: z.array(marketplaceItemSchema),
	targets: z.array(marketplaceTargetSchema),
	installed: z.array(marketplaceInstalledSchema),
	included: z.array(marketplaceIncludedItemSchema),
	mcpStatuses: z.record(z.string(), marketplaceMcpStatusSchema),
	mcpInstallationStatuses: z.record(z.string(), marketplaceMcpStatusSchema).default({}),
	mcpTransports: z.record(z.string(), marketplaceMcpTransportSchema).optional(),
	errors: z.array(z.string()),
	stale: z.boolean(),
	fetchedAt: z.number().int().nonnegative().nullable(),
});
export type MarketplaceSnapshot = z.infer<typeof marketplaceSnapshotSchema>;

export const marketplaceListInputSchema = z.object({
	workspaceId: z.string().optional(),
	workSessionId: z.string().min(1).optional(),
});

export const marketplaceMutationInputSchema = z.object({
	item: marketplaceItemRefSchema,
	scope: marketplaceScopeSchema,
	workspaceId: z.string().optional(),
	method: z.string().optional(),
	parameters: z.record(z.string(), z.string()).optional(),
	/**
	 * The MCP configuration template shown to the user when they confirmed. Required for MCP
	 * installs: main refuses to install if the catalog no longer holds exactly this template.
	 */
	reviewedContent: z.string().optional(),
});
export type MarketplaceMutationInput = z.infer<typeof marketplaceMutationInputSchema>;

export const marketplaceMutationResultSchema = z.object({
	ok: z.literal(true),
	path: z.string().optional(),
});

/** An MCP server id safe to embed as a single URL path segment. */
export const mcpServerIdSchema = z
	.string()
	.min(1)
	.refine((id) => id !== "." && id !== ".." && !id.includes("/") && !id.includes("\\"), {
		message: "Invalid MCP server id.",
	});

export const marketplaceMcpAuthenticateInputSchema = z.object({
	id: mcpServerIdSchema,
	workspaceId: z.string().optional(),
});

export const marketplaceMcpReconnectInputSchema = z.object({
	id: mcpServerIdSchema,
	workSessionId: z.string().min(1).optional(),
	workspaceId: z.string().min(1).optional(),
	scope: marketplaceScopeSchema.optional(),
});
export type MarketplaceMcpReconnectInput = z.infer<typeof marketplaceMcpReconnectInputSchema>;

export const marketplaceMcpReconnectResultSchema = z.object({
	ok: z.literal(true),
	id: z.string().min(1),
	status: marketplaceMcpStatusSchema,
});
export type MarketplaceMcpReconnectResult = z.infer<typeof marketplaceMcpReconnectResultSchema>;

/** A bare executable name resolved through PATH; paths and templates are never probed. */
export const mcpCommandSchema = z.string().regex(/^[\w.+-]+$/);

export const marketplaceCheckCommandsInputSchema = z.object({
	commands: z.array(mcpCommandSchema).max(16),
});

export const missingMcpCommandSchema = z.object({
	command: mcpCommandSchema,
	/** Commands that install the runtime providing `command` on this OS; empty when there is no safe one-liner. */
	installCommands: z.array(z.string()),
});
export type MissingMcpCommand = z.infer<typeof missingMcpCommandSchema>;

export const marketplaceCheckCommandsResultSchema = z.object({
	missing: z.array(missingMcpCommandSchema),
});

export const workspaceToolSchema = z.object({
	type: z.enum(["mcp", "skill", "command"]),
	id: z.string().min(1),
	name: z.string().min(1),
	description: z.string(),
	/** Every workspace has it (the App library), or only this one. */
	origin: z.enum(["app", "workspace"]),
	/** Installed in this workspace through the Marketplace, so it can be removed here. */
	removable: z.boolean(),
	/** Where it lives in the workspace (a skill's folder, a command's file), when known. */
	detail: z.string().optional(),
	/** An MCP server's state in this workspace, as Kilo reports it. */
	status: marketplaceMcpStatusSchema.optional(),
});
export type WorkspaceTool = z.infer<typeof workspaceToolSchema>;

export const workspaceToolsSchema = z.object({ tools: z.array(workspaceToolSchema) });
export type WorkspaceTools = z.infer<typeof workspaceToolsSchema>;
