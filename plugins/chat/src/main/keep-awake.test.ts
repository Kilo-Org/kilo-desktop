import { afterEach, describe, expect, it, vi } from "vitest";

import { KeepAwake, PromptQueues } from "../contracts";
import { bootChatMain, chat } from "./test-boot";

const stops: (() => Promise<void>)[] = [];

async function boot(options: Parameters<typeof bootChatMain>[0] = {}) {
	const release = vi.fn();
	const acquire = vi.fn(() => release);
	const host = await bootChatMain({
		chats: [chat("root"), chat("child", { parentId: "root", directory: "/other/worktree" })],
		chatHostServices: { sleepInhibitor: { acquire } },
		...options,
	});
	stops.push(() => host.kernel.stop());
	return { ...host, awake: host.chatSdk.domainObjects.get(KeepAwake)!, acquire, release };
}

afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	vi.useRealTimers();
});

describe("Keep Awake", () => {
	it("cannot be enabled by another plugin or on a host without the capability", async () => {
		const { awake, as } = await boot();
		const external = as("kilo.core").get(KeepAwake)!;
		await expect(
			external.methods.setEnabled({ enabled: true, confirmed: true }),
		).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		expect(awake.getState().enabled).toBe(false);
		const browser = await boot({ chatHostServices: {} });
		expect(browser.awake.getState().available).toBe(false);
		await expect(
			browser.awake.methods.setEnabled({ enabled: true, confirmed: true }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
	});

	it("requires opt-in and keeps one lease for background chats until the last one finishes", async () => {
		const { awake, core, acquire, release } = await boot();
		core.setStatus("child", "busy");
		expect(acquire).not.toHaveBeenCalled();
		await expect(awake.methods.setEnabled({ enabled: true })).rejects.toMatchObject({
			code: "PERMISSION_DENIED",
		});
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		expect(awake.getState()).toMatchObject({ enabled: true, active: true, confirmed: true });
		core.setStatus("root", "retry");
		core.setStatus("child", "idle");
		expect(acquire).toHaveBeenCalledOnce();
		expect(release).not.toHaveBeenCalled();
		core.setStatus("root", "idle");
		expect(release).toHaveBeenCalledOnce();
		expect(awake.getState()).toMatchObject({ enabled: true, active: false });
	});

	it("holds a scheduled wakeup through the handoff to its turn, and bounds a canceled wakeup", async () => {
		vi.useFakeTimers();
		const { awake, core, acquire, release } = await boot();
		core.setActivity("child", { pendingWakeups: 1 });
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		expect(awake.getState().active).toBe(true);
		core.setActivity("child", { pendingWakeups: 0 });
		await vi.advanceTimersByTimeAsync(4_999);
		expect(release).not.toHaveBeenCalled();
		core.setStatus("child", "busy");
		await vi.advanceTimersByTimeAsync(1);
		expect(acquire).toHaveBeenCalledOnce();
		core.setStatus("child", "idle");
		expect(release).toHaveBeenCalledOnce();

		core.setActivity("root", { pendingWakeups: 1 });
		core.setActivity("root", { pendingWakeups: 0 });
		await vi.advanceTimersByTimeAsync(5_000);
		expect(release).toHaveBeenCalledTimes(2);
	});

	it("does not keep stale wakeups over disconnect, but checks again after reconnect", async () => {
		const { awake, core, release, acquire, kernel } = await boot();
		core.setActivity("child", { pendingWakeups: 1 });
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		await kernel.flush();
		expect(core.refreshWakeups).toHaveBeenCalledOnce();
		core.setConnected(false);
		core.setActivity("child", { pendingWakeups: undefined });
		expect(awake.getState()).toMatchObject({ enabled: true, active: false });
		expect(release).toHaveBeenCalledOnce();
		core.setConnected(true);
		await kernel.flush();
		expect(core.refreshWakeups).toHaveBeenCalledTimes(2);
		expect(acquire).toHaveBeenCalledOnce();
		core.setStatus("root", "busy");
		await kernel.stop();
		expect(release).toHaveBeenCalledTimes(2);
	});

	it("turns off cleanly even when releasing the native lease throws", async () => {
		const { awake, core, acquire, release } = await boot();
		release.mockImplementationOnce(() => {
			throw new Error("native stop failed");
		});
		core.setStatus("root", "busy");
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		await expect(awake.methods.setEnabled({ enabled: false })).resolves.toBeUndefined();
		expect(awake.getState()).toMatchObject({ enabled: false, active: false });
		core.setStatus("root", "retry");
		expect(release).toHaveBeenCalledOnce();
		await awake.methods.setEnabled({ enabled: true });
		expect(acquire).toHaveBeenCalledTimes(2);
		expect(awake.getState().active).toBe(true);
	});

	it("rechecks wakeups when a new worktree appears while a check is in flight", async () => {
		const { awake, core } = await boot();
		let resolveFirst!: (verified: boolean) => void;
		core.refreshWakeups.mockReturnValueOnce(
			new Promise((resolve) => {
				resolveFirst = resolve;
			}),
		);
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		core.upsert(chat("new", { directory: "/new/worktree" }));
		expect(core.refreshWakeups).toHaveBeenCalledOnce();
		resolveFirst(true);
		await vi.waitFor(() => expect(core.refreshWakeups).toHaveBeenCalledTimes(2));
		core.upsert(chat("same", { directory: "/new/worktree" }));
		expect(core.refreshWakeups).toHaveBeenCalledTimes(2);
	});

	it("keeps a dispatching queue awake but releases after a failed send pauses it", async () => {
		const { awake, core, chatSdk, acquire, release } = await boot();
		const queues = chatSdk.domainObjects.get(PromptQueues)!;
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		let resolveSend!: () => void;
		core.promptGate = new Promise((resolve) => {
			resolveSend = resolve;
		});
		core.failPrompts = true;
		await queues.methods.enqueue({
			chatId: "root",
			id: "msg",
			prompt: {
				text: "Continue",
				textParts: [{ type: "text", text: "Continue" }],
				attachmentParts: [],
			},
		});
		expect(acquire).toHaveBeenCalledOnce();
		resolveSend();
		await vi.waitFor(() => expect(queues.getState().queues.root?.paused).toBe(true));
		expect(release).toHaveBeenCalledOnce();
	});

	it("reports snapshot failure, retries, and expires stale coverage without a handoff", async () => {
		vi.useFakeTimers();
		const { awake, core, release } = await boot();
		core.refreshWakeups.mockReturnValue(false);
		core.expireWakeups.mockImplementation(() =>
			core.setActivity("root", { pendingWakeups: undefined }),
		);
		core.setActivity("root", { pendingWakeups: 1 });
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		await vi.advanceTimersByTimeAsync(0);
		expect(awake.getState().error).toMatch(/scheduled wakeups/);
		await vi.advanceTimersByTimeAsync(59_999);
		expect(core.refreshWakeups.mock.calls.length).toBeGreaterThan(1);
		expect(awake.getState().active).toBe(true);
		await vi.advanceTimersByTimeAsync(1);
		expect(release).toHaveBeenCalledOnce();
		core.refreshWakeups.mockReturnValue(true);
		await vi.advanceTimersByTimeAsync(15_000);
		expect(awake.getState()).toMatchObject({ active: false, enabled: true, error: undefined });
	});

	it("requires a manual retry after a native error and remembers only the notice across launches", async () => {
		const { awake, core, acquire, storage, kernel } = await boot();
		acquire.mockImplementationOnce(() => {
			throw new Error("blocked");
		});
		core.setStatus("root", "busy");
		await awake.methods.setEnabled({ enabled: true, confirmed: true });
		expect(awake.getState()).toMatchObject({
			enabled: true,
			active: false,
			error: expect.any(String),
		});
		core.setStatus("root", "retry");
		expect(acquire).toHaveBeenCalledOnce();
		await awake.methods.setEnabled({ enabled: false });
		await awake.methods.setEnabled({ enabled: true });
		expect(awake.getState().active).toBe(true);
		await kernel.stop();
		const relaunched = await boot({ storage });
		expect(relaunched.awake.getState()).toMatchObject({
			confirmed: true,
			enabled: false,
			active: false,
		});
	});
});
