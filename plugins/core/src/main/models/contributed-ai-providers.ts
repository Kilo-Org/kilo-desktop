import type { PluginSdk } from "@kilo-desktop/kernel";

import { AiProviderSourcePoint, ServerEnv } from "../../contracts";
import { sanitizeContributedEnv, scrubInheritedServerEnv } from "../server-env-policy";

/** What plugins say about the AI providers they contribute (`kilo.core/ai-provider-source`). */

function stringEnv(value: unknown): Record<string, string> | undefined {
	if (!value || typeof value !== "object") return undefined;
	const entries: [string, string][] = [];
	for (const [name, item] of Object.entries(value)) {
		if (typeof item === "string") entries.push([name, item]);
	}
	return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function contributedAiProviders(sdk: PluginSdk): Set<string> {
	return new Set(
		sdk.extensions
			.list(AiProviderSourcePoint)
			.map((contribution) => contribution.metadata.aiProviderId),
	);
}

export function contributedContextWindows(
	sdk: PluginSdk,
): Record<string, Readonly<Record<string, number>>> {
	const windows: Record<string, Readonly<Record<string, number>>> = {};
	for (const contribution of sdk.extensions.list(AiProviderSourcePoint)) {
		const stated = contribution.implementation?.read()?.contextWindows;
		if (stated) windows[contribution.metadata.aiProviderId] = stated;
	}
	return windows;
}

export function contributedProviderInfo(sdk: PluginSdk): {
	baseUrls: Record<string, string>;
	envSources: Record<string, string>[];
} {
	const baseUrls = Object.create(null) as Record<string, string>;
	const envSources: Record<string, string>[] = [];
	for (const contribution of sdk.extensions.list(AiProviderSourcePoint)) {
		try {
			const config = contribution.implementation?.read();
			if (!config) continue;
			const options = config.entry.options;
			if (options && typeof options === "object" && !Array.isArray(options)) {
				const baseURL = (options as Record<string, unknown>).baseURL;
				if (typeof baseURL === "string") baseUrls[contribution.metadata.aiProviderId] = baseURL;
			}
			const env = stringEnv(config.env);
			if (env) envSources.push(env);
		} catch {
			// A failing contribution is skipped rather than breaking every provider's classification.
		}
	}
	return { baseUrls, envSources };
}

/**
 * The environment Kilo resolves `{env:NAME}` against, mirroring the server's
 * inherited-env scrubbing and reserved-key filtering. Contributed values use
 * last-write-wins by contribution recency on the server; that order lives in
 * the agent's env manager, so conflicting values here stay unresolved rather
 * than risk classifying with a value the server does not use.
 */
export function providerResolutionEnv(
	sdk: PluginSdk,
	processEnv: NodeJS.ProcessEnv | undefined,
	contributedEnvSources: readonly Readonly<Record<string, string>>[],
): Record<string, string | undefined> {
	const env = scrubInheritedServerEnv(processEnv ?? process.env);
	const sources: Record<string, string>[] = [];
	for (const contribution of sdk.extensions.list(ServerEnv)) {
		try {
			const values = stringEnv(contribution.implementation?.read());
			if (values) sources.push(sanitizeContributedEnv(values).env);
		} catch {
			// A failing server-env contribution is skipped.
		}
	}
	for (const source of contributedEnvSources) sources.push(sanitizeContributedEnv(source).env);
	const valuesByName = new Map<string, Set<string>>();
	for (const source of sources) {
		for (const [name, value] of Object.entries(source)) {
			const values = valuesByName.get(name) ?? new Set<string>();
			values.add(value);
			valuesByName.set(name, values);
		}
	}
	for (const [name, values] of valuesByName) {
		if (values.size === 1) env[name] = [...values][0];
		else delete env[name];
	}
	return env;
}
