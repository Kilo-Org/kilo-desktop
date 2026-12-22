import type { ServerConnection, UserConfigFile } from "../../contracts";

export type KiloServerConnection = ServerConnection;

/** The server manager's own status; `ready` carries the address it listens on. */
export type KiloServerStatus =
	| { readonly status: "stopped" }
	| { readonly status: "starting" }
	| { readonly status: "ready"; readonly baseUrl: string; readonly version: string }
	| {
			readonly status: "error";
			readonly message: string;
			/** Diagnostic detail from stderr when the server exits early. */
			readonly detail?: string;
			/** A known cause the app explains in its own words. */
			readonly reason?: KiloServerFailureReason;
	  };

/** `moved-to-v2`: the Kilo v1 CLI stopped because this computer has moved to Kilo v2. */
export type KiloServerFailureReason = "moved-to-v2";

type KiloConfigEntries = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

/** One source's complete Kilo configuration, each part keyed by its name in Kilo. */
export interface KiloConfigurationState {
	/** Kilo config `mcp` entries. */
	readonly mcpEntries: KiloConfigEntries;
	/** Kilo config `agent` entries. */
	readonly agents: KiloConfigEntries;
	/** Kilo config `command` entries. */
	readonly commands: KiloConfigEntries;
	/** Desktop-managed Kilo plugin modules, by absolute path. */
	readonly plugins: Readonly<Record<string, string>>;
	/** Skill folders (holding `SKILL.md`), by absolute path. */
	readonly skills: Readonly<Record<string, string>>;
}

export type KiloGlobalConfigFile = UserConfigFile;
