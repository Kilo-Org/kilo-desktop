import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

import { permissionRuleSchema } from "./chats";
import { serverStatusSchema } from "./server";

export const inspectConfigInputSchema = z
	.object({
		/** Workspace folder to inspect for project `.kilo/kilo.json(c)` / `opencode.json(c)`. */
		directory: z.string().min(1).optional(),
		/** Chat (Kilo session) id whose saved `session.permission` rules should be included. */
		chatId: z.string().min(1).optional(),
	})
	.optional();
export type InspectConfigInput = z.input<typeof inspectConfigInputSchema>;

export const configFileLayerSchema = z.object({
	path: z.string(),
	/** All coexisting files merged for this layer when more than one exists. */
	files: z.array(z.string()).optional(),
	exists: z.boolean(),
	/** Parsed, secret-redacted config object; null when absent or unparseable. */
	config: z.record(z.string(), z.unknown()).nullable(),
	/** Pretty-printed, secret-redacted JSON representation; null when absent or unparseable. */
	rawRedacted: z.string().nullable(),
	/** Parse or read error without raw file text. */
	parseError: z.string().optional(),
});
export type ConfigFileLayer = z.output<typeof configFileLayerSchema>;

export const configDirLayerSchema = configFileLayerSchema.extend({
	directory: z.string(),
	/** Ownership map from `.kilo-desktop-ownership.json`, keyed by `<section>:<entryId>`. */
	owners: z.record(z.string(), z.string()),
});
export type ConfigDirLayer = z.output<typeof configDirLayerSchema>;

export const inlineConfigLayerSchema = z.object({
	/** `live` came from the running `kilo serve` spawn; `preview` was computed while stopped. */
	source: z.enum(["live", "preview"]),
	config: z.record(z.string(), z.unknown()),
	rawRedacted: z.string(),
});
export type InlineConfigLayer = z.output<typeof inlineConfigLayerSchema>;

export const sessionPermissionLayerSchema = z.object({
	chatId: z.string(),
	title: z.string(),
	directory: z.string().nullable(),
	status: z.enum(["loaded", "server-stopped", "unavailable"]),
	rules: z.array(permissionRuleSchema),
	error: z.string().optional(),
});
export type SessionPermissionLayer = z.output<typeof sessionPermissionLayerSchema>;

export const inspectedAgentSchema = z.object({
	name: z.string(),
	displayName: z.string().optional(),
	mode: z.enum(["primary", "subagent", "all"]),
	native: z.boolean().optional(),
	hidden: z.boolean().optional(),
	/** Full resolved permission ruleset returned by Kilo's `GET /agent` for this agent. */
	permission: z.array(permissionRuleSchema),
});
export type InspectedAgent = z.output<typeof inspectedAgentSchema>;

export const inspectedAgentsLayerSchema = z.object({
	status: z.enum(["loaded", "server-stopped", "unavailable"]),
	agents: z.array(inspectedAgentSchema),
	error: z.string().optional(),
});
export type InspectedAgentsLayer = z.output<typeof inspectedAgentsLayerSchema>;

export const liveConfigLayerSchema = z.object({
	status: z.enum(["loaded", "server-stopped", "unavailable"]),
	config: z.record(z.string(), z.unknown()).nullable(),
	rawRedacted: z.string().nullable(),
	error: z.string().optional(),
});
export type LiveConfigLayer = z.output<typeof liveConfigLayerSchema>;

export const desktopToolInfoSchema = z.object({
	key: z.string(),
	pluginId: z.string(),
	wireName: z.string(),
	title: z.string(),
	approval: z.enum(["auto", "ask"]),
	readOnly: z.boolean(),
	destructive: z.boolean(),
	requiresSignIn: z.boolean(),
});
export type DesktopToolInfo = z.output<typeof desktopToolInfoSchema>;

export const configInspectionSnapshotSchema = z.object({
	inspectedAt: z.number(),
	serverStatus: serverStatusSchema,
	userGlobal: configFileLayerSchema,
	project: configFileLayerSchema.nullable(),
	configDir: configDirLayerSchema,
	inlineContent: inlineConfigLayerSchema,
	liveConfig: liveConfigLayerSchema,
	agents: inspectedAgentsLayerSchema,
	sessionPermission: sessionPermissionLayerSchema.nullable(),
	desktopTools: z.array(desktopToolInfoSchema),
});
export type ConfigInspectionSnapshot = z.output<typeof configInspectionSnapshotSchema>;

/**
 * Read-only, secret-redacted inspection of Kilo's layered configuration and
 * permission rules (user global, project, `KILO_CONFIG_DIR` + ownership
 * sidecar, `KILO_CONFIG_CONTENT`, per-session rules, and desktop tools).
 * Never exposes `kilo.core/server` connection credentials or raw secrets.
 */
export const KiloConfigInspection = defineDomainObject({
	id: "kilo.core/config-inspection",
	home: "main",
	description: "Read-only, redacted inspection of Kilo's layered configuration and permissions.",
	state: z.object({}),
	methods: {
		inspect: method(inspectConfigInputSchema, configInspectionSnapshotSchema),
	},
});
