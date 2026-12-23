import { KernelError } from "@kilo-desktop/kernel";

import {
	isRecord,
	requestServer,
	serverBase,
	type CustomServer,
	type ServerRequestOptions,
} from "./custom-server-request";

export interface ServerModel {
	readonly id: string;
	/** vLLM's `max_model_len`: the context size it runs the model with. */
	readonly contextWindow?: number;
}

const LIST_TIMEOUT_MS = 10_000;
/** Anthropic pages its list; this is its largest page. */
const ANTHROPIC_PAGE = "?limit=1000";

/**
 * The models a custom AI provider's server offers, from the model list next
 * to its chat endpoint (`<base URL>/models`), in the server's order. Throws a
 * `KernelError` a person can act on when the server can't be asked.
 */
export async function listServerModels(
	server: CustomServer,
	options: ServerRequestOptions,
): Promise<ServerModel[]> {
	const base = serverBase(server.baseUrl);
	if (base === undefined) {
		throw new KernelError("VALIDATION", "The base URL must start with http:// or https://.");
	}
	const query = server.apiFormat === "anthropic-messages" ? ANTHROPIC_PAGE : "";
	let response: Response;
	try {
		response = await requestServer(`${base}/models${query}`, server, {
			...options,
			timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
		});
	} catch (cause) {
		throw new KernelError(
			"UNAVAILABLE",
			`Can't reach ${base}. Check the base URL and that the server is running.`,
			{ cause },
		);
	}
	if (!response.ok) throw refusal(response.status, base);

	const body: unknown = await response.json().catch(() => undefined);
	const entries = isRecord(body) ? body.data : body;
	if (!Array.isArray(entries)) {
		throw new KernelError("BUSINESS", `${base} didn't return a list of models. Add them by hand.`);
	}
	const models = entries.flatMap((entry: unknown) => {
		const id = isRecord(entry) && typeof entry.id === "string" ? entry.id.trim() : "";
		return id ? [[id, serverModel(id, entry as Record<string, unknown>)] as const] : [];
	});
	return [...new Map(models).values()];
}

function serverModel(id: string, entry: Record<string, unknown>): ServerModel {
	const length = entry.max_model_len;
	return typeof length === "number" && Number.isInteger(length) && length > 0
		? { id, contextWindow: length }
		: { id };
}

function refusal(status: number, base: string): KernelError {
	if (status === 401 || status === 403) {
		return new KernelError(
			"PERMISSION_DENIED",
			`The server refused the request (${status}). Check the API key.`,
		);
	}
	if (status === 404) {
		return new KernelError(
			"NOT_FOUND",
			`There is no model list at ${base}. Check the base URL (it usually ends in /v1), or add the models by hand.`,
		);
	}
	return new KernelError("UNAVAILABLE", `The server answered with an error (${status}).`);
}
