import { describe, expect, it } from "vitest";

import { openDerivedLimits } from "./derived-limits";
import type { PluginStorage } from "@kilo-desktop/kernel";

function memoryStorage() {
	const saved = new Map<string, Record<string, unknown>>();
	let gets = 0;
	let sets = 0;
	const storage = {
		dir: "/tmp/kilo",
		kv: ({ namespace = "kv", defaults = {} }: { namespace?: string; defaults?: object }) => {
			const key = namespace;
			if (!saved.has(key)) saved.set(key, { ...defaults });
			return {
				snapshot: () => ({ ...saved.get(key)! }),
				get: (name: string) => {
					gets += 1;
					return saved.get(key)![name];
				},
				set: (patch: Record<string, unknown>) => {
					sets += 1;
					const next = { ...saved.get(key), ...patch };
					saved.set(key, next);
					return { ...next };
				},
				clear: () => {
					saved.set(key, {});
				},
			};
		},
	} as unknown as PluginStorage;
	return { storage, counts: () => ({ gets, sets }) };
}

describe("derived limits", () => {
	it("reads each set from storage once and looks models up in memory", () => {
		const { storage, counts } = memoryStorage();
		const limits = openDerivedLimits(storage);
		const atOpen = counts().gets;

		for (let index = 0; index < 500; index += 1) {
			limits.contexts.get("vllm", `model-${String(index)}`);
			limits.outputs.get("vllm", `model-${String(index)}`);
		}

		expect(counts().gets).toBe(atOpen);
		expect(counts().gets).toBe(2);
	});

	it("keeps recorded and replaced limits in memory without another read", () => {
		const { storage, counts } = memoryStorage();
		const limits = openDerivedLimits(storage);
		const atOpen = counts().gets;

		limits.contexts.record("vllm", { qwen: 65_536 });
		limits.outputs.record("vllm", { qwen: 13_107 });
		expect(limits.contexts.get("vllm", "qwen")).toBe(65_536);
		expect(limits.outputs.get("vllm", "qwen")).toBe(13_107);

		limits.contexts.record("vllm", { llama: 32_768 });
		expect(limits.contexts.get("vllm", "qwen")).toBe(65_536);
		expect(limits.contexts.get("vllm", "llama")).toBe(32_768);

		limits.contexts.replace("vllm", { llama: 16_384 });
		expect(limits.contexts.get("vllm", "qwen")).toBeUndefined();
		expect(limits.contexts.get("vllm", "llama")).toBe(16_384);
		expect(counts().gets).toBe(atOpen);
	});

	it("persists changes for the next activation", () => {
		const { storage } = memoryStorage();
		openDerivedLimits(storage).contexts.record("vllm", { qwen: 65_536 });

		expect(openDerivedLimits(storage).contexts.get("vllm", "qwen")).toBe(65_536);
	});
});
