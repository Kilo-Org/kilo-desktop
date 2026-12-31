import { afterEach, describe, expect, it } from "vitest";

import { createTestKernelPair, type TestKernelPair } from "@kilo-desktop/kernel/testing";

import manifest from "../../../plugin.json";
import {
	onScreenNow,
	WORK_SESSIONS_DEFINITIONS,
	WORK_SESSIONS_PLUGIN_ID,
	WorkSessions,
} from "../../contracts";
import { createWorkSessionsMainEntry } from "../entry";
import { bootWorkSessions, storageWithWorkspaces } from "../test-boot";

const pairs: TestKernelPair[] = [];

afterEach(async () => {
	for (const { main } of pairs.splice(0)) await main.stop();
});

/** kilo.work-sessions in main, with a main window and a pop-out that only report. */
async function boot() {
	const registration = { manifest, definitions: WORK_SESSIONS_DEFINITIONS };
	const storage = storageWithWorkspaces();
	const pair = await createTestKernelPair({
		main: [
			{
				...registration,
				entry: createWorkSessionsMainEntry({
					fileWatcher: () => ({
						subscribeFn: async () => ({ unsubscribe: async () => {} }),
						realpath: (path) => path,
					}),
				}),
			},
		],
		renderer: [{ ...registration, entry: { register: () => {} } }],
		mainHostServices: () => ({ storage }),
	});
	pairs.push(pair);
	const popOut = await pair.openWindow("pop", { role: "secondary", params: {} });
	const workSessionsIn = (kernel: typeof popOut) =>
		kernel.sdkFor(WORK_SESSIONS_PLUGIN_ID).domainObjects.get(WorkSessions)!;
	const workSessions = pair.main.kernelSdk.domainObjects.get(WorkSessions)!;
	return {
		...pair,
		workSessions,
		mainWindow: workSessionsIn(pair.renderer),
		popOut: workSessionsIn(popOut),
		onScreen: () => workSessions.getState().onScreen,
	};
}

describe("work sessions on screen", () => {
	it("are what each window says it shows, kept when the work sessions change", async () => {
		const { mainWindow, popOut, onScreen, workSessions } = await boot();
		expect(onScreen()).toEqual({});

		await mainWindow.methods.reportOnScreen({ workSessionId: "a", visible: true });
		await popOut.methods.reportOnScreen({ workSessionId: null, visible: false });
		await workSessions.methods.create({ title: "Another" });

		expect(onScreen()).toEqual({
			main: { workSessionId: "a", visible: true },
			pop: { workSessionId: null, visible: false },
		});
	});

	it("go with their window", async () => {
		const { main, mainWindow, popOut, onScreen } = await boot();
		await mainWindow.methods.reportOnScreen({ workSessionId: "a", visible: true });
		await popOut.methods.reportOnScreen({ workSessionId: null, visible: true });

		main.windowEvents.opened("pop", { role: "secondary" });
		main.windowEvents.closed("pop");

		expect(onScreen()).toEqual({ main: { workSessionId: "a", visible: true } });
	});

	it("are only for kilo.work-sessions' own windows to say", async () => {
		const { own, kernel } = await bootWorkSessions();

		await expect(
			own.domainObjects
				.get(WorkSessions)!
				.methods.reportOnScreen({ workSessionId: "a", visible: true }),
		).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		await kernel.stop();
	});
});

describe("onScreenNow", () => {
	it("counts only visible windows", () => {
		expect(
			onScreenNow({
				main: { workSessionId: "a", visible: false },
				pop: { workSessionId: null, visible: true },
			}),
		).toEqual({ visible: true, workSessionIds: new Set() });
		expect(onScreenNow({ main: { workSessionId: "a", visible: true } })).toEqual({
			visible: true,
			workSessionIds: new Set(["a"]),
		});
		expect(onScreenNow({})).toEqual({ visible: false, workSessionIds: new Set() });
	});
});
