import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

const configFileSchema = z.object({
	/** Absolute path of the workspace's kilo.json (or kilo.jsonc, .kilo/kilo.json…). */
	path: z.string(),
	/** The path relative to the primary folder's parent, e.g. `app/kilo.json`. */
	displayPath: z.string(),
	/** Whether git tracks it, so committing it shares the settings with the team. */
	tracked: z.boolean(),
});

/** One setting the workspace's kilo.json sets, which differs from the app's. */
const configOverrideSchema = z.object({
	setting: z.string(),
	/** The workspace settings page that owns the setting. */
	page: z.enum(["memory", "models", "agents", "permissions", "tools"]),
	value: z.string(),
});

export const workspaceConfigSummarySchema = z.object({
	/** Null when the workspace has no config file of its own. */
	file: configFileSchema.nullable(),
	overrides: z.array(configOverrideSchema),
	/** Why the config file couldn't be read, when it couldn't. */
	error: z.string().optional(),
});
export type WorkspaceConfigSummary = z.output<typeof workspaceConfigSummarySchema>;
export type WorkspaceConfigOverride = z.output<typeof configOverrideSchema>;

const instructionFileSchema = z.object({
	/** As the user sees it: the path relative to its folder, or as written in kilo.json. */
	entry: z.string(),
	/** Absolute path, or null for a glob or URL entry. */
	path: z.string().nullable(),
	scope: z.enum(["workspace", "global"]),
	/** Found by name (AGENTS.md…) or listed under `instructions` in kilo.json. */
	source: z.enum(["discovered", "config"]),
	/** Null when it can't be checked (a glob or URL). */
	exists: z.boolean().nullable(),
});
export type InstructionFile = z.output<typeof instructionFileSchema>;

const modelValuesSchema = z.object({
	/** `model`: the default model, as `provider/model`. */
	model: z.string().nullable(),
	/** `small_model`: used for titles and other light work. */
	smallModel: z.string().nullable(),
	/** The default agent's reasoning effort (`agent.<default agent>.variant`). */
	effort: z.string().nullable(),
});

export const workspaceModelsSchema = z.object({
	/** What the workspace's kilo.json sets; null where it inherits. */
	workspace: modelValuesSchema,
	/** What the global kilo.json sets; null where it leaves the CLI's default. */
	global: modelValuesSchema,
	/** The agent the effort applies to. */
	defaultAgent: z.string(),
});
export type WorkspaceModels = z.output<typeof workspaceModelsSchema>;

const permissionActionSchema = z.enum(["allow", "ask", "deny"]);

export const permissionRuleEntrySchema = z.object({
	/** The tool or permission (`bash`, `edit`, `webfetch`, `external_directory`…). */
	tool: z.string().min(1),
	/** The glob it matches; `*` for everything. */
	pattern: z.string().min(1),
	action: permissionActionSchema,
});
export type PermissionRuleEntry = z.output<typeof permissionRuleEntrySchema>;

const permissionRulesSchema = z.object({
	/** Checked first: this workspace's kilo.json, in file order. */
	workspace: z.array(permissionRuleEntrySchema),
	/** Then the global kilo.json's. */
	global: z.array(permissionRuleEntrySchema),
});
export type PermissionRules = z.output<typeof permissionRulesSchema>;

export const permissionDecisionSchema = z.object({
	id: z.string(),
	at: z.number(),
	chatId: z.string(),
	/** Null when the request was answered before it could be read. */
	tool: z.string().nullable(),
	patterns: z.array(z.string()),
	decision: z.enum(["allowed-once", "always-allowed", "blocked"]),
	/** Who answered: the person, or auto-approve. */
	by: z.enum(["you", "auto"]),
});
export type PermissionDecision = z.output<typeof permissionDecisionSchema>;

const memoryValuesSchema = z.object({
	/** `memory_model`: the model that saves memory notes; the session's when null. */
	memoryModel: z.string().nullable(),
	/** `commit_message.prompt`: replaces Kilo's commit message instructions; Kilo's own when null. */
	commitPrompt: z.string().nullable(),
});
export const memorySettingsSchema = z.object({
	/** What this scope's kilo.json sets (Global Defaults: the global one). */
	own: memoryValuesSchema,
	/** What Global Defaults sets, which a workspace inherits; empty for Global Defaults itself. */
	inherited: memoryValuesSchema,
});
export type MemorySettings = z.output<typeof memorySettingsSchema>;

/** How many decisions each workspace keeps; older ones drop off. */
export const PERMISSION_LOG_LIMIT = 500;

const workspaceMcpServerSchema = z.object({
	name: z.string(),
	/** False when the workspace turns the server off. */
	enabled: z.boolean(),
	/** The workspace configures the server itself, rather than only switching an inherited one. */
	defined: z.boolean(),
});
export type WorkspaceMcpServer = z.output<typeof workspaceMcpServerSchema>;

const workspaceInput = z.object({ workspaceId: z.string().min(1) });
/**
 * A workspace, or `null` for Global Defaults: the user's global Kilo config,
 * which every workspace inherits until its own kilo.json sets a value. For
 * `null`, results put the global values where a workspace's own would be.
 */
const scopeInput = z.object({ workspaceId: z.string().min(1).nullable() });

export const GLOBAL_DEFAULT_SETTINGS = [
	"model",
	"smallModel",
	"effort",
	"instructions",
	"permissions",
	"mcp",
	"memoryModel",
	"commitPrompt",
	"defaultAgent",
] as const;
export type GlobalDefaultSetting = (typeof GLOBAL_DEFAULT_SETTINGS)[number];

const globalOverridesSchema = z.object({
	/** Per setting, the workspaces whose kilo.json sets their own value, and what it is. */
	overrides: z.record(
		z.enum(GLOBAL_DEFAULT_SETTINGS),
		z.array(z.object({ workspaceId: z.string(), value: z.string() })),
	),
});
export type GlobalOverrides = z.output<typeof globalOverridesSchema>;
const instructionFilesSchema = z.object({ files: z.array(instructionFileSchema) });

/**
 * A workspace's own Kilo config: the kilo.json in its primary folder, the
 * settings in it that differ from the app's, and the instruction files agents
 * read in the workspace. Only the workspace's `instructions` list is written.
 */
export const WorkspaceConfig = defineDomainObject({
	id: "kilo.work-sessions/workspace-config",
	home: "main",
	description: "A workspace's own kilo.json and the settings in it that differ from the app's.",
	state: z.object({}),
	events: {
		/** A permission decision was added to the workspace's log. */
		"permission-logged": z.object({ workspaceId: z.string(), entry: permissionDecisionSchema }),
	},
	methods: {
		summary: method(workspaceInput, workspaceConfigSummarySchema),
		/** Workspace files first, then global ones, in the order agents read them. */
		instructionFiles: method(scopeInput, instructionFilesSchema),
		/** Adds files to the workspace kilo.json's `instructions`, creating kilo.json if needed. */
		addInstructionFiles: method(
			scopeInput.extend({ paths: z.array(z.string().min(1)).min(1) }),
			instructionFilesSchema,
		),
		/** The workspace's models next to the global ones it inherits. */
		models: method(scopeInput, workspaceModelsSchema),
		/** Sets (a string) or clears (null) workspace models; left-out fields stay as they are. */
		setModels: method(
			scopeInput.extend({
				model: z.string().min(1).nullable().optional(),
				smallModel: z.string().min(1).nullable().optional(),
				effort: z.string().min(1).nullable().optional(),
			}),
			workspaceModelsSchema,
		),
		/** The permission rules agents follow in the workspace, workspace first. */
		permissionRules: method(scopeInput, permissionRulesSchema),
		/** Adds (or replaces, for the same tool and pattern) a rule in the workspace's kilo.json. */
		addPermissionRule: method(
			scopeInput.extend({ rule: permissionRuleEntrySchema }),
			permissionRulesSchema,
		),
		/** Removes a rule from the workspace's kilo.json. */
		removePermissionRule: method(
			scopeInput.extend({ tool: z.string().min(1), pattern: z.string().min(1) }),
			permissionRulesSchema,
		),
		/** The memory model and commit message prompt, next to what is inherited. */
		memorySettings: method(scopeInput, memorySettingsSchema),
		/** Sets (a string) or clears (null) them; left-out fields stay as they are. */
		setMemorySettings: method(
			scopeInput.extend({
				memoryModel: z.string().min(1).nullable().optional(),
				commitPrompt: z.string().min(1).nullable().optional(),
			}),
			memorySettingsSchema,
		),
		/** The agent new sessions start with (`default_agent`), next to what is inherited. */
		defaultAgent: method(
			scopeInput,
			z.object({ own: z.string().nullable(), inherited: z.string().nullable() }),
		),
		/** Sets (a name) or clears (null) the scope's default agent. */
		setDefaultAgent: method(
			scopeInput.extend({ agent: z.string().min(1).nullable() }),
			z.object({ own: z.string().nullable(), inherited: z.string().nullable() }),
		),
		/** The agents a workspace's kilo.json turns off (`agent.<name>.disable`). */
		disabledAgents: method(workspaceInput, z.object({ names: z.array(z.string()) })),
		/** For each Global Default, the workspaces that override it. */
		globalOverrides: method(z.object({}), globalOverridesSchema),
		/** The permission decisions made in the workspace's chats, newest first. */
		permissionLog: method(workspaceInput, z.object({ entries: z.array(permissionDecisionSchema) })),
		clearPermissionLog: method(workspaceInput, z.undefined()),
		/** The MCP servers the workspace's kilo.json configures or switches. */
		mcpServers: method(workspaceInput, z.object({ servers: z.array(workspaceMcpServerSchema) })),
		/**
		 * Turns an MCP server on or off in this workspace only. Turning an
		 * inherited server back on removes the workspace's switch, so it
		 * follows the App again.
		 */
		setMcpEnabled: method(
			workspaceInput.extend({ name: z.string().min(1), enabled: z.boolean() }),
			z.object({ servers: z.array(workspaceMcpServerSchema) }),
		),
		/** The workspaces whose kilo.json turns an agent off. */
		agentDisabledIn: method(
			z.object({ name: z.string().min(1) }),
			z.object({ workspaceIds: z.array(z.string()) }),
		),
		/**
		 * Turns an agent off in this workspace only (`agent.<name>.disable` in
		 * its kilo.json), or back on, which removes the workspace's switch.
		 */
		setAgentEnabled: method(
			workspaceInput.extend({ name: z.string().min(1), enabled: z.boolean() }),
			z.undefined(),
		),
		/** Removes an entry from the workspace kilo.json's `instructions`. */
		removeInstructionFile: method(
			scopeInput.extend({ entry: z.string().min(1) }),
			instructionFilesSchema,
		),
	},
});
