/**
 * Loopback output-frame host for nteract Pages' sandboxed view frames
 * (`dist/output/worker.js` → `PAGES_OUTPUT_FRAME_URL`).
 *
 * Pages renders interactive Vega-Lite charts, module views, and anywidget
 * views inside a cross-origin `@nteract/output-frame` iframe. On a local
 * loopback host (`http://localhost:<port>`), the output frame must sit on a
 * distinct loopback hostname (`http://127.0.0.1:<framePort>`) so Pages'
 * cookies are never sent to it, and its CSP must admit Pages' loopback origin
 * for `script-src`, `style-src`, and `font-src` so view libraries load from
 * `/catalog/<revision>/`.
 */
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
const REWRITTEN_DIRECTIVES = ["script-src", "style-src", "font-src"] as const;

export const OUTPUT_FRAME_WORKER_PATH = "output/worker.js";

export interface OutputFrameServer {
	readonly origin: string;
	readonly url: string;
	close(): Promise<void>;
}

export interface StartOutputFrameOptions {
	/** Bundled `output/worker.js` from the Pages build. */
	readonly workerPath: string;
	/** Public origin of the local Pages host (e.g. `http://localhost:<port>`). */
	readonly pagesOrigin: string;
}

interface WorkerModule {
	readonly default?: {
		fetch(request: Request): Response | Promise<Response>;
	};
}

/**
 * Extends the output Worker's CSP to admit scripts, styles, and fonts from a
 * local loopback `pagesOrigin`. An `https:` origin is already admitted and
 * returned unchanged; anything else throws.
 */
export function localFrameCsp(pagesOrigin: string, csp: string): string {
	const url = new URL(pagesOrigin);
	if (url.origin !== pagesOrigin) throw new Error(`Not an origin: ${pagesOrigin}`);
	if (url.protocol === "https:") return csp;
	if (url.protocol !== "http:" || !LOOPBACK.has(url.hostname)) {
		throw new Error(`A local Pages origin is http on a loopback name, not ${pagesOrigin}`);
	}
	const directives = csp.split("; ");
	for (const name of REWRITTEN_DIRECTIVES) {
		const index = directives.findIndex((directive) => directive.startsWith(`${name} `));
		if (index === -1) throw new Error(`The frame CSP has no ${name}`);
		directives[index] = `${directives[index]} ${url.origin}`;
	}
	return directives.join("; ");
}

async function loadOutputWorker(workerPath: string): Promise<NonNullable<WorkerModule["default"]>> {
	const source = await readFile(workerPath, "utf8");
	// `output/worker.js` is bundled by nteract as a single self-contained ES
	// module with no imports. Loading it as a data URL avoids requiring a
	// `package.json` with `"type": "module"` in plugin storage and avoids stale
	// module cache entries when the Pages build updates.
	const dataUrl = `data:text/javascript;base64,${Buffer.from(source, "utf8").toString("base64")}`;
	const loaded = (await import(/* @vite-ignore */ dataUrl)) as WorkerModule;
	if (typeof loaded.default?.fetch !== "function") {
		throw new Error(`The Pages output worker at ${workerPath} has no default.fetch handler.`);
	}
	return loaded.default;
}

export async function startLocalOutputFrame(
	options: StartOutputFrameOptions,
): Promise<OutputFrameServer> {
	const worker = await loadOutputWorker(options.workerPath);
	const server = createServer((req, res) => {
		void (async () => {
			try {
				const incoming = new Headers();
				for (const [name, value] of Object.entries(req.headers)) {
					if (Array.isArray(value)) {
						for (const item of value) incoming.append(name, item);
					} else if (value !== undefined) {
						incoming.set(name, value);
					}
				}
				const response = await worker.fetch(
					new Request(`http://127.0.0.1${req.url ?? "/"}`, {
						method: req.method ?? "GET",
						headers: incoming,
					}),
				);
				const headers: Record<string, string> = Object.fromEntries(response.headers.entries());
				if (headers["content-security-policy"]) {
					headers["content-security-policy"] = localFrameCsp(
						options.pagesOrigin,
						headers["content-security-policy"],
					);
				}
				res.writeHead(response.status, headers);
				res.end(Buffer.from(await response.arrayBuffer()));
			} catch {
				if (!res.headersSent) res.writeHead(500).end();
			}
		})();
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	const { port } = server.address() as AddressInfo;
	const origin = `http://127.0.0.1:${port}`;
	return {
		origin,
		url: `${origin}/frame/v2/`,
		close: () =>
			new Promise<void>((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}
