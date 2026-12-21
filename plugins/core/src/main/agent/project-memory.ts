import { createKiloClient } from "@kilocode/sdk/v2/client";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { KernelError } from "@kilo-desktop/kernel";

import {
	KiloProjectMemory,
	MEMORY_GROUPS,
	type MemoryNote,
	type ProjectMemory,
	type ServerConnection,
} from "../../contracts";

const GROUP_BY_FILE = new Map(MEMORY_GROUPS.map((group) => [`${group}.md`, group]));
const field = (line: string, name: string) => new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(line)?.[1];

/** Kilo's `items` listing (one `- id=… key=… :: text` line per note) as notes. */
export function parseMemoryItems(items: string): MemoryNote[] {
	return items.split("\n").flatMap((line) => {
		if (!line.startsWith("- id=")) return [];
		const split = line.indexOf(" :: ");
		if (split === -1) return [];
		const head = line.slice(0, split);
		const group = GROUP_BY_FILE.get(field(head, "source") ?? "");
		const id = field(head, "id");
		const key = field(head, "key");
		if (!group || !id || !key) return [];
		const updated = Date.parse(field(head, "updated") ?? "");
		return [
			{
				id,
				key,
				group,
				section: field(head, "section") ?? "",
				text: line.slice(split + 4),
				updatedAt: Number.isNaN(updated) ? null : updated,
			},
		];
	});
}

type MemoryClient = ReturnType<typeof createKiloClient>["memory"];

/**
 * The `kilo.core/project-memory` domain object: Kilo's project memory for a
 * folder, read and changed through the Kilo server (`/memory/*`), which only
 * kilo.core talks to for other plugins. Every change returns the memory as
 * Kilo now has it. An edit is forget + remember under the same group, since
 * Kilo's own "correct" adds a separate correction instead.
 */
export function activateProjectMemory(
	sdk: PluginSdk,
	options: {
		readonly connect: () => Promise<ServerConnection>;
		readonly createClient?: typeof createKiloClient;
	},
): void {
	const createClient = options.createClient ?? createKiloClient;
	const memoryFor = async (directory: string): Promise<MemoryClient> => {
		const connection = await options.connect();
		const authorization = Buffer.from(`${connection.username}:${connection.password}`).toString(
			"base64",
		);
		return createClient({
			baseUrl: connection.baseUrl,
			headers: { Authorization: `Basic ${authorization}` },
			directory,
		}).memory;
	};
	const read = async (directory: string): Promise<ProjectMemory> => {
		const memory = await memoryFor(directory);
		const { data } = await memory.show({}, { throwOnError: true });
		return { enabled: data.state.enabled, folder: data.root, notes: parseMemoryItems(data.items) };
	};
	const run = async (directory: string, change: (memory: MemoryClient) => Promise<unknown>) => {
		try {
			await change(await memoryFor(directory));
		} catch (error) {
			throw new KernelError(
				"UNAVAILABLE",
				error instanceof Error && error.message
					? error.message
					: "Kilo couldn't change its memory.",
			);
		}
		return read(directory);
	};

	sdk.domainObjects.provide(KiloProjectMemory, () => ({
		initialState: {},
		methods: {
			read: ({ directory }) => read(directory),
			setEnabled: ({ directory, enabled }) =>
				run(directory, (memory) =>
					enabled
						? memory.enable({}, { throwOnError: true })
						: memory.disable({}, { throwOnError: true }),
				),
			remember: ({ directory, text, group, replaces }) =>
				run(directory, async (memory) => {
					if (replaces) await memory.forget({ query: replaces }, { throwOnError: true });
					await memory.remember({ text, file: `${group}.md` }, { throwOnError: true });
				}),
			forget: ({ directory, key }) =>
				run(directory, (memory) => memory.forget({ query: key }, { throwOnError: true })),
		},
	}));
}
