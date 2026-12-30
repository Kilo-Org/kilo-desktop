import { EventEmitter } from "node:events";

import type { WebContents } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { recoverRenderer } from "./RendererRecovery.js";

class FakeContents extends EventEmitter {
	readonly reload = vi.fn();
	readonly isDestroyed = vi.fn(() => false);
}

function setup(options: { quitting?: boolean; confirm?: boolean } = {}) {
	const contents = new FakeContents();
	const close = vi.fn();
	const log = vi.fn();
	const isQuitting = vi.fn(() => options.quitting ?? false);
	const confirmReload = vi.fn(async () => options.confirm ?? true);
	let now = 0;
	recoverRenderer(contents as unknown as WebContents, {
		log,
		isQuitting,
		confirmReload,
		close,
		now: () => now,
	});
	const crash = async (reason = "oom") => {
		contents.emit("render-process-gone", {}, { reason, exitCode: 5 });
		await vi.runAllTimersAsync();
	};
	return {
		contents,
		close,
		log,
		isQuitting,
		confirmReload,
		crash,
		advance: (ms: number) => (now += ms),
	};
}

describe("recoverRenderer", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		return () => vi.useRealTimers();
	});

	it("reloads a window whose renderer died", async () => {
		const { contents, crash } = setup();
		await crash();
		expect(contents.reload).toHaveBeenCalledTimes(1);
	});

	it("leaves a clean exit, a quitting app and a closed window alone", async () => {
		const clean = setup();
		await clean.crash("clean-exit");
		const quitting = setup({ quitting: true });
		await quitting.crash();
		const closed = setup();
		closed.contents.isDestroyed.mockReturnValue(true);
		await closed.crash();
		for (const { contents } of [clean, quitting, closed]) {
			expect(contents.reload).not.toHaveBeenCalled();
		}
	});

	it("asks before reloading a window that keeps crashing, and closes it when told to", async () => {
		const { contents, close, confirmReload, crash } = setup({ confirm: false });
		for (let i = 0; i < 4; i++) await crash();
		expect(contents.reload).toHaveBeenCalledTimes(3);
		expect(confirmReload).toHaveBeenCalledTimes(1);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it.each([true, false])(
		"leaves the window alone when the app quits while asking (answer: %s)",
		async (answer) => {
			const { contents, close, confirmReload, crash, isQuitting } = setup();
			confirmReload.mockImplementation(async () => {
				isQuitting.mockReturnValue(true);
				return answer;
			});
			for (let i = 0; i < 4; i++) await crash();
			expect(confirmReload).toHaveBeenCalledTimes(1);
			expect(contents.reload).toHaveBeenCalledTimes(3);
			expect(close).not.toHaveBeenCalled();
		},
	);

	it("logs a recovery that fails", async () => {
		const asking = setup();
		asking.confirmReload.mockRejectedValue(new Error("no dialog"));
		for (let i = 0; i < 4; i++) await asking.crash();
		expect(asking.log).toHaveBeenLastCalledWith(expect.stringContaining("no dialog"));

		const reloading = setup();
		reloading.contents.reload.mockImplementation(() => {
			throw new Error("no contents");
		});
		await reloading.crash();
		expect(reloading.log).toHaveBeenLastCalledWith(expect.stringContaining("no contents"));
	});

	it("keeps reloading on its own when crashes are far apart", async () => {
		const { contents, confirmReload, crash, advance } = setup();
		for (let i = 0; i < 6; i++) {
			await crash();
			advance(60_000);
		}
		expect(contents.reload).toHaveBeenCalledTimes(6);
		expect(confirmReload).not.toHaveBeenCalled();
	});
});
