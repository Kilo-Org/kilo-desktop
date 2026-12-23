import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

export const agentCatalogInputSchema = z
	.object({
		directory: z.string().min(1).optional(),
	})
	.optional();
export type AgentCatalogInput = z.input<typeof agentCatalogInputSchema>;

export const catalogSkillSchema = z.object({
	name: z.string(),
	description: z.string().nullable(),
	location: z.string(),
	trusted: z.boolean().nullable(),
});
export type CatalogSkill = z.output<typeof catalogSkillSchema>;

export const catalogCommandSourceSchema = z.enum(["command", "mcp", "skill"]);
export type CatalogCommandSource = z.output<typeof catalogCommandSourceSchema>;

export const catalogCommandSchema = z.object({
	name: z.string(),
	description: z.string().nullable(),
	source: catalogCommandSourceSchema,
	agent: z.string().nullable(),
	model: z.string().nullable(),
	subtask: z.boolean(),
	hints: z.array(z.string()),
});
export type CatalogCommand = z.output<typeof catalogCommandSchema>;

export const catalogAgentModeSchema = z.enum(["primary", "subagent", "all"]);
export type CatalogAgentMode = z.output<typeof catalogAgentModeSchema>;

export const catalogAgentModelSchema = z.object({
	providerID: z.string(),
	modelID: z.string(),
});
export type CatalogAgentModel = z.output<typeof catalogAgentModelSchema>;

export const catalogAgentSchema = z.object({
	name: z.string(),
	displayName: z.string().nullable(),
	description: z.string().nullable(),
	mode: catalogAgentModeSchema,
	source: z.string().nullable(),
	native: z.boolean(),
	hidden: z.boolean(),
	deprecated: z.boolean(),
	model: catalogAgentModelSchema.nullable(),
});
export type CatalogAgent = z.output<typeof catalogAgentSchema>;

export const catalogMcpStatusValueSchema = z.enum([
	"connected",
	"disabled",
	"failed",
	"needs_auth",
	"needs_client_registration",
]);
export type CatalogMcpStatusValue = z.output<typeof catalogMcpStatusValueSchema>;

export const catalogMcpServerSchema = z.object({
	name: z.string(),
	status: catalogMcpStatusValueSchema,
	error: z.string().nullable(),
});
export type CatalogMcpServer = z.output<typeof catalogMcpServerSchema>;

export const agentCatalogSchema = z.object({
	directory: z.string().nullable(),
	skills: z.array(catalogSkillSchema),
	commands: z.array(catalogCommandSchema),
	agents: z.array(catalogAgentSchema),
	mcp: z.array(catalogMcpServerSchema),
	computedAt: z.number(),
});
export type AgentCatalog = z.output<typeof agentCatalogSchema>;
export type AgentCatalogSnapshot = AgentCatalog;

/**
 * Read-only catalog of skills, commands, agents and live MCP server status
 * for a directory. Intentionally omits skill content, command templates,
 * agent prompts, permissions and options.
 */
export const AgentCatalog = defineDomainObject({
	id: "kilo.core/agent-catalog",
	home: "main",
	description:
		"Read-only catalog of skills, commands, agents and live MCP server status for a directory.",
	state: z.object({}),
	methods: {
		catalog: method(agentCatalogInputSchema, agentCatalogSchema),
	},
});
