import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { KernelLogger } from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost } from "@kilo-desktop/kernel/testing";

import manifest from "../../plugin.json";
import {
	FileWatcher,
	HAS_VCS_KEY,
	HAS_WORKSPACES_KEY,
	LayoutPresets,
	Panes,
	WORK_SESSIONS_DEFINITIONS,
	WorkSessions,
	Workspaces,
} from "../contracts";
import { workSessionsMainEntry } from "./index";
import { FakeCore } from "./test-boot";

let root: string;
beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "kilo-work-sessions-entry-"));
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

function recordingLogger() {
	const errors: unknown[][] = [];
	const logger: KernelLogger = {
		debug: () => {},
		info: () => {},
		warn: () => {},
		error: (...args) => void errors.push(args),
	};
	return { logger, errors };
}

/** Boots the production entry the way the host's removability test does: test host, nothing else. */
async function bootProduction(
	withCore: boolean,
	storage = createMemoryStorage(path.join(root, "kilo.work-sessions")),
) {
	const { logger, errors } = recordingLogger();
	const kernel = createMainKernel({
		host: createTestHost(),
		registrations: [
			...(withCore ? [new FakeCore().registration] : []),
			{ manifest, definitions: WORK_SESSIONS_DEFINITIONS, entry: workSessionsMainEntry },
		],
		hostServices: () => ({ storage }),
		logger,
	});
	await kernel.start();
	return { kernel, errors };
}

describe("kilo.work-sessions in main", () => {
	it.each([true, false])(
		"activates every area cleanly, with kilo.core present: %s",
		async (withCore) => {
			const { kernel, errors } = await bootProduction(withCore);
			const get = kernel.kernelSdk.domainObjects;

			expect(kernel.pluginState("kilo.work-sessions")).toBe("active");
			for (const domainObject of [Workspaces, FileWatcher, WorkSessions, Panes, LayoutPresets]) {
				expect(get.get(domainObject), domainObject.id).not.toBeNull();
			}
			expect(kernel.kernelSdk.context.get(HAS_WORKSPACES_KEY)).toBe(false);
			expect(kernel.kernelSdk.context.get(HAS_VCS_KEY)).toBe(false);
			await get.get(Workspaces)!.methods.checkFolders(undefined);
			expect(errors).toEqual([]);
			await kernel.stop();
		},
	);

	it("activates cleanly when layout-presets and panes contain unknown arrangements from another branch", async () => {
		const storage = createMemoryStorage(path.join(root, "kilo.work-sessions"));
		storage.saved.set("layout-presets", {
			presets: [
				{
					id: "desktop-preset",
					name: "Desktop",
					template: {
						version: 2,
						arrangement: "kilo.work-session-desktop/desktop",
						arrangementData: { windows: {} },
						slots: [{ id: "s1", kind: "kilo.chat/agent" }],
						groups: [{ id: "g1", tabs: ["s1"], activePaneId: "s1", width: 480, pinned: false }],
					},
				},
				{ id: "broken-preset", name: "Broken", template: { version: 99 } },
			],
			defaultPresetId: "broken-preset",
			importedFromOrigin: true,
		});
		storage.saved.set("panes", {
			byWorkSession: {
				wses_desktop: {
					panes: [
						{
							id: "pane_1",
							kind: "kilo.chat/agent",
							title: "Chat",
							metadata: {},
							ordinal: 1,
						},
					],
					activePaneId: "pane_1",
					layout: '{"groups":[]}',
					arrangement: "kilo.work-session-desktop/desktop",
					arrangementData: { windows: {} },
				},
			},
		});

		const { kernel, errors } = await bootProduction(true, storage);
		const get = kernel.kernelSdk.domainObjects;

		expect(kernel.pluginState("kilo.work-sessions")).toBe("active");
		for (const domainObject of [Workspaces, FileWatcher, WorkSessions, Panes, LayoutPresets]) {
			expect(get.get(domainObject), domainObject.id).not.toBeNull();
		}
		expect(get.get(LayoutPresets)!.getState()).toMatchObject({
			presets: [{ id: "desktop-preset", template: { arrangement: "tiles" } }],
			defaultPresetId: null,
		});
		expect(get.get(Panes)!.getState().byWorkSession.wses_desktop).toMatchObject({
			activePaneId: "pane_1",
			layout: '{"groups":[]}',
			arrangement: "tiles",
		});
		expect(errors).toEqual([]);
		await kernel.stop();
	});
});
