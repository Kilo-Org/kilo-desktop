import { constants } from "node:fs";
import { chmod, cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** What the Pages worker is told at start (its `.dev.vars`). */
export interface PagesServerVars {
	readonly port: number;
	/** The identity bridge (`PAGES_KILO_APP_URL`). */
	readonly kiloAppUrl: string;
	readonly audience: string;
	readonly exchangeSecret: string;
	/** Signs Pages' session cookies; kept across runs so sign-ins survive a restart. */
	readonly sessionSecret: string;
	/** Cross-origin loopback output frame (`PAGES_OUTPUT_FRAME_URL`) for interactive views. */
	readonly outputFrameUrl?: string;
}

export interface PrepareServerFolderOptions {
	/**
	 * Pages' build: either a local `apps/pages/dist` checkout or an extracted
	 * `pages-package-<build_id>.tar.gz` release bundle.
	 */
	readonly buildDir: string;
	/** celld's project folder; its `.celld/` holds the server's data and is never touched. */
	readonly serverDir: string;
	readonly vars: PagesServerVars;
}

const RECEIPT = "build-receipt.json";
const WRANGLER = "wrangler.json";
const DEV_VARS = ".dev.vars";
const DATA_DIR = ".celld";
const STAGE_MANIFEST = "staged.json";

const LOCAL_D1_DATABASES = [
	{ binding: "DB", database_name: "pages-next-auth", database_id: "pages-next-auth" },
	{ binding: "PAGES_USAGE", database_name: "pages-usage", database_id: "pages-usage" },
] as const;

const LOCAL_R2_BUCKETS = [{ binding: "PAGES_ASSETS", bucket_name: "pages-images" }] as const;

/** The browser reaches Pages at `localhost`, the origin its sign-in cookies are set for. */
export const pagesPublicOrigin = (port: number) => `http://localhost:${port}`;

export function devVarsText(vars: PagesServerVars): string {
	const origin = pagesPublicOrigin(vars.port);
	const entries: Record<string, string> = {
		NOTEBOOK_CLOUD_APP_SESSION_SECRET: vars.sessionSecret,
		// Also what lets Pages accept a loopback http `PAGES_KILO_APP_URL`.
		NOTEBOOK_CLOUD_LOCAL_OIDC: "true",
		PAGES_CATALOG_INDEX: "1",
		PAGES_SIGNED_OUT_HOME: "sign-in",
		...(vars.outputFrameUrl ? { PAGES_OUTPUT_FRAME_URL: vars.outputFrameUrl } : {}),
		NOTEBOOK_CLOUD_OIDC_FLOW: "server",
		NOTEBOOK_CLOUD_PUBLIC_ORIGIN: origin,
		NOTEBOOK_CLOUD_OIDC_ISSUER: `${origin}/dev/oidc`,
		NOTEBOOK_CLOUD_OIDC_CLIENT_ID: "pages-next-local",
		NOTEBOOK_CLOUD_OIDC_AUDIENCE: "pages-next-local",
		NOTEBOOK_CLOUD_OIDC_PRINCIPAL_NAMESPACE: "pages-next-local",
		PAGES_KILO_APP_URL: vars.kiloAppUrl,
		PAGES_KILO_AUDIENCE: vars.audience,
		PAGES_KILO_EXCHANGE_SECRET: vars.exchangeSecret,
	};
	return `${Object.entries(entries)
		.map(([key, value]) => `${key}=${value}`)
		.join("\n")}\n`;
}

/**
 * Normalizes a Pages `wrangler.json` for local `celld dev`. Works for both a
 * local `apps/pages/dist` build and a deployment-neutral `pages-package`
 * release tarball: strips cron triggers and Cloudflare-only fetch/egress
 * guards (`global_fetch_strictly_public`, `PAGES_OAUTH_METADATA_EGRESS`), and
 * supplies local D1/R2 bindings and Worker name when the release tarball omits
 * them.
 */
export function localWranglerConfig(raw: Record<string, unknown>): Record<string, unknown> {
	const config: Record<string, unknown> = { ...raw };
	delete config["triggers"];
	delete config["observability"];
	delete config["preview_urls"];
	if (typeof config["name"] !== "string" || !config["name"]) {
		config["name"] = "nteract-pages-next";
	}
	if (Array.isArray(config["compatibility_flags"])) {
		const flags = config["compatibility_flags"].filter(
			(flag) => flag !== "global_fetch_strictly_public",
		);
		if (flags.length > 0) config["compatibility_flags"] = flags;
		else delete config["compatibility_flags"];
	}
	if (config["vars"] && typeof config["vars"] === "object" && !Array.isArray(config["vars"])) {
		const vars = { ...(config["vars"] as Record<string, unknown>) };
		delete vars["PAGES_OAUTH_METADATA_EGRESS"];
		config["vars"] = vars;
	}
	if (!Array.isArray(config["d1_databases"])) {
		config["d1_databases"] = LOCAL_D1_DATABASES.map((entry) => ({ ...entry }));
	}
	if (!Array.isArray(config["r2_buckets"])) {
		config["r2_buckets"] = LOCAL_R2_BUCKETS.map((entry) => ({ ...entry }));
	}
	return config;
}

async function readReceipt(dir: string): Promise<string | undefined> {
	try {
		return await readFile(path.join(dir, RECEIPT), "utf8");
	} catch {
		return undefined;
	}
}

/**
 * Replaces everything but the data folder with the build. The receipt is
 * written last, so an interrupted copy is redone next time. Files are cloned
 * where the filesystem can (APFS) and symlinks are followed: celld refuses
 * anything that isn't a regular file inside its project.
 */
async function copyBuild(buildDir: string, serverDir: string, receipt: string): Promise<void> {
	await mkdir(serverDir, { recursive: true });
	const stale = (await readdir(serverDir)).filter((name) => name !== DATA_DIR);
	await Promise.all(
		stale.map((name) => rm(path.join(serverDir, name), { recursive: true, force: true })),
	);
	const copied = (await readdir(buildDir)).filter(
		(name) => name !== RECEIPT && name !== WRANGLER && name !== STAGE_MANIFEST,
	);
	await Promise.all(
		copied.map((name) =>
			cp(path.join(buildDir, name), path.join(serverDir, name), {
				recursive: true,
				dereference: true,
				mode: constants.COPYFILE_FICLONE,
			}),
		),
	);
	await writeFile(path.join(serverDir, RECEIPT), receipt);
}

/**
 * Readies celld's project folder for a run: the build, copied in again only
 * when its `build-receipt.json` changed; `wrangler.json` normalized for local
 * celld; and this run's `.dev.vars`.
 */
export async function prepareServerFolder(
	options: PrepareServerFolderOptions,
): Promise<{ copied: boolean }> {
	const { buildDir, serverDir, vars } = options;
	const receipt = await readReceipt(buildDir);
	if (receipt === undefined) {
		throw new Error(`The Pages build at ${buildDir} has no ${RECEIPT}.`);
	}
	const copied = receipt !== (await readReceipt(serverDir));
	if (copied) await copyBuild(buildDir, serverDir, receipt);

	const wrangler = localWranglerConfig(
		JSON.parse(await readFile(path.join(buildDir, WRANGLER), "utf8")) as Record<string, unknown>,
	);
	await writeFile(path.join(serverDir, WRANGLER), `${JSON.stringify(wrangler, null, "\t")}\n`);

	const devVars = path.join(serverDir, DEV_VARS);
	await writeFile(devVars, devVarsText(vars), { mode: 0o600 });
	await chmod(devVars, 0o600);
	return { copied };
}
