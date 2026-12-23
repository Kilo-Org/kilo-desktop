import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Readable } from "node:stream";

import { KernelError } from "@kilo-desktop/kernel";
import { GitNoCommonAncestorError, GitPatchTooLargeError } from "@kilo-desktop/git-client";

import {
	DIFF_BASE_REF_HEADER,
	diffModeSchema,
	PATCH_BYTE_LENGTH_HEADER,
	type DiffMode,
} from "../../contracts";
import { GitDiffBaseError, type GitServicePatchResult } from "./git-service";

/**
 * The service slice the protocol handler needs; `GitService` satisfies it.
 * Structural on purpose so the handler is unit-testable with a fake.
 */
export interface GitProtocolService {
	createPatch(options: {
		readonly cwd: string;
		readonly mode?: DiffMode;
		readonly unlimited?: boolean;
	}): Promise<GitServicePatchResult | null>;
	/** Remove a patch file created by {@link GitProtocolService.createPatch}. */
	releasePatch(patchPath: string): Promise<void>;
}

export interface CreateGitProtocolHandlerOptions {
	readonly service: GitProtocolService;
	/** Injectable directory probe so unit tests need no filesystem. */
	readonly existsDirectory?: (directory: string) => Promise<boolean>;
	/** The app's renderer origins, allowed to read kilo-git responses; read per request. */
	readonly allowedOrigins: () => readonly string[];
}

/**
 * Route shape: `kilo-git://diff/patch?cwd=<absolute path>[&unlimited=1]`.
 * `unlimited=1` lifts the patch size cap. URLPattern routes a non-special scheme; the full-match components pin the single endpoint,
 * and any unmatched URL is an unknown endpoint.
 */
const PATCH_ROUTE = new URLPattern("kilo-git://diff/patch");

const defaultExistsDirectory = async (directory: string): Promise<boolean> => {
	try {
		return (await stat(directory)).isDirectory();
	} catch {
		return false;
	}
};

function createTextResponse(
	body: string,
	status: number,
	corsOrigin: string | undefined,
	extraHeaders: Readonly<Record<string, string>> = {},
): Response {
	return new Response(body, {
		status,
		headers: {
			"Content-Type": "text/plain; charset=utf-8",
			"Cache-Control": "no-store",
			...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin } : {}),
			...extraHeaders,
		},
	});
}

/**
 * `kilo-git://` protocol request handler. Streams the patch file main
 * generates: the node `fs.ReadStream`'s `'close'` event fires both on full
 * consumption and on the destroy `Readable.toWeb` issues when the renderer
 * cancels the fetch (unmount, refresh, abort) — one hook covers every
 * termination path, and `toWeb` handles backpressure itself. A mid-stream
 * read error errors the web stream, so the renderer's fetch rejects into its
 * error state; the patch file is still released because 'close' follows the
 * error destroy.
 *
 * Error contract (text bodies, non-200):
 * - 400 — bad `cwd` (missing, not absolute, not an existing directory), or
 *   an `unlimited` value other than `1`
 * - 403 — the service refused the cwd (outside every workspace folder —
 *   `VALIDATION` KernelError)
 * - 404 — unknown endpoint, or not a git repository (service returned `null`)
 * - 413 — the patch exceeds the size cap; auto-refresh pauses on it.
 *   `unlimited=1` bypasses the cap. Carries `X-Patch-Byte-Length`.
 * - 500 — unexpected failure (message deliberately generic; detail stays in
 *   git-client's log)
 * - 503 — git binary missing (`KernelError` from the service)
 */
export function createGitProtocolHandler(
	options: CreateGitProtocolHandlerOptions,
): (request: Request) => Promise<Response> {
	const existsDirectory = options.existsDirectory ?? defaultExistsDirectory;
	return async (request: Request): Promise<Response> => {
		// Echo only allowed origins; anything else gets no CORS grant (and the
		// renderer's fetch fails closed).
		const origin = request.headers.get("Origin");
		const corsOrigin =
			origin !== null && options.allowedOrigins().includes(origin) ? origin : undefined;

		const routeMatch = PATCH_ROUTE.exec(request.url);
		if (routeMatch === null) {
			return createTextResponse("Unknown endpoint.", 404, corsOrigin);
		}
		// URLPattern only matched because the URL parsed; URL cannot throw here.
		const requestUrl = new URL(request.url);

		const cwd = requestUrl.searchParams.get("cwd");
		if (cwd === null || cwd === "") {
			return createTextResponse("The `cwd` query parameter is required.", 400, corsOrigin);
		}
		if (!isAbsolute(cwd)) {
			return createTextResponse("`cwd` must be an absolute directory path.", 400, corsOrigin);
		}
		if (!(await existsDirectory(cwd))) {
			return createTextResponse("`cwd` must be an existing directory.", 400, corsOrigin);
		}
		// Strict on purpose: a typo must not silently fall back to the cap.
		const unlimitedParam = requestUrl.searchParams.get("unlimited");
		if (unlimitedParam !== null && unlimitedParam !== "1") {
			return createTextResponse('`unlimited` must be "1" when present.', 400, corsOrigin);
		}
		const modeParam = requestUrl.searchParams.get("mode");
		let mode: DiffMode = "uncommitted";
		if (modeParam !== null) {
			const parsed = diffModeSchema.safeParse(modeParam);
			if (!parsed.success) {
				return createTextResponse(
					'`mode` must be "uncommitted" or "committed" when present.',
					400,
					corsOrigin,
				);
			}
			mode = parsed.data;
		}

		let patch: GitServicePatchResult | null;
		try {
			patch = await options.service.createPatch({
				cwd,
				mode,
				unlimited: unlimitedParam === "1",
			});
		} catch (error) {
			if (error instanceof KernelError) {
				// A VALIDATION KernelError is the service refusing this cwd
				// (outside every workspace folder) — 403. Any other
				// KernelError is a service-availability failure (git binary
				// missing) — 503.
				return createTextResponse(
					error.message,
					error.code === "VALIDATION" ? 403 : 503,
					corsOrigin,
				);
			}
			if (error instanceof GitDiffBaseError || error instanceof GitNoCommonAncestorError) {
				return createTextResponse(error.message, 422, corsOrigin);
			}
			if (error instanceof GitPatchTooLargeError) {
				// The app shell is a different origin, so a custom header
				// must be exposed explicitly for fetch to read it.
				return createTextResponse(error.message, 413, corsOrigin, {
					[PATCH_BYTE_LENGTH_HEADER]: String(error.byteLength),
					"Access-Control-Expose-Headers": PATCH_BYTE_LENGTH_HEADER,
				});
			}
			return createTextResponse("The diff could not be generated.", 500, corsOrigin);
		}
		if (patch === null) {
			return createTextResponse("Not a git repository.", 404, corsOrigin);
		}

		const releasePatch = () => options.service.releasePatch(patch.patchPath).catch(() => undefined);
		const baseRefHeaders: Record<string, string> =
			patch.baseRef !== undefined
				? {
						[DIFF_BASE_REF_HEADER]: encodeURIComponent(patch.baseRef),
						"Access-Control-Expose-Headers": DIFF_BASE_REF_HEADER,
					}
				: {};

		// An empty working tree or identical branch tip is a valid state: 200 with
		// an empty body lets the viewer render its "no changes" state instead of an error.
		if (patch.byteLength === 0) {
			await releasePatch();
			return createTextResponse("", 200, corsOrigin, baseRefHeaders);
		}

		try {
			const nodeStream = createReadStream(patch.patchPath);
			nodeStream.on("close", () => {
				void releasePatch();
			});
			return new Response(Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>, {
				headers: {
					"Content-Type": "text/plain; charset=utf-8",
					"Cache-Control": "no-store",
					...(corsOrigin ? { "Access-Control-Allow-Origin": corsOrigin } : {}),
					...baseRefHeaders,
				},
			});
		} catch {
			await releasePatch();
			return createTextResponse("The diff could not be generated.", 500, corsOrigin);
		}
	};
}
