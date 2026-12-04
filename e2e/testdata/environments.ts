/**
 * The worker's conda sandbox: `envsDir` is conda's first envs directory and holds the seed;
 * `condarcPath` keeps real creates offline.
 */
export type CondaSandbox = { envsDir: string; pkgsDir: string; condarcPath: string };

/** Settings → Conda Environments (kilo.environments) copy and the sandbox's environment names. */
export const environmentsData = {
	/** From kilo.environments' settings-section contribution, rendered by kilo.shell. */
	description: "Manage your conda environments and packages.",
	flagMissingMessage:
		"Settings should list Conda Environments; package:e2e must force the `environments-feature` flag on",
	/** Seeded on disk in the worker's conda sandbox before the app starts. */
	seededEnvName: "e2e-seeded",
	/** A reserved conda name, checked by the real main-process prefix check. */
	reservedEnvName: "base",
	/** Never created: a free name is all the prefix check needs to unlock Create. */
	freeEnvName: "e2e-ready",
	/** Created by the create-flow spec; the sandbox is fresh for every worker. */
	createdEnvName: "e2e-created",
	/** The real bridge applies an empty create offline; allow for its cold start. */
	createTimeoutMs: 180_000,
	/**
	 * One budget for the whole load: Kilo sign-in (up to 120s on a cold CI Kilo server) plus the
	 * bridge's cold start (the panel waits out 120s before it offers a retry), with margin. Stays
	 * under the 360s test timeout so the shell and settings steps still fit.
	 */
	settledTimeoutMs: 270_000,
} as const;
