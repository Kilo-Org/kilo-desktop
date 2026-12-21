import { describe, expect, it, vi } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";

import { chatPaneObject } from "../../contracts";
import { bindChatToPane } from "./bind-pane-chat";

describe("bindChatToPane", () => {
	it("retries transient update failures and links the chat to the pane", async () => {
		const update = vi
			.fn()
			.mockRejectedValueOnce(new Error("EBUSY: panes.json locked"))
			.mockResolvedValueOnce(undefined);
		const waits: number[] = [];
		const onFailure = vi.fn();

		const linked = await bindChatToPane(
			{ methods: { update } as never },
			"wses_1",
			"pane_1",
			"ses_1",
			{
				retryDelaysMs: [150, 500],
				wait: async (ms) => {
					waits.push(ms);
				},
				onFailure,
			},
		);

		expect(linked).toBe(true);
		expect(update).toHaveBeenCalledTimes(2);
		expect(update).toHaveBeenCalledWith({
			workSessionId: "wses_1",
			paneId: "pane_1",
			object: chatPaneObject("ses_1"),
		});
		expect(waits).toEqual([150]);
		expect(onFailure).not.toHaveBeenCalled();
	});

	it("stops immediately on KernelError NOT_FOUND without retrying", async () => {
		const notFound = new KernelError("NOT_FOUND", "Pane gone");
		const update = vi.fn().mockRejectedValue(notFound);
		const wait = vi.fn(async () => {});
		const onFailure = vi.fn();

		const linked = await bindChatToPane(
			{ methods: { update } as never },
			"wses_1",
			"pane_1",
			"ses_1",
			{ retryDelaysMs: [150, 500], wait, onFailure },
		);

		expect(linked).toBe(false);
		expect(update).toHaveBeenCalledTimes(1);
		expect(wait).not.toHaveBeenCalled();
		expect(onFailure).toHaveBeenCalledWith(notFound);
	});

	it("still retries unbranded errors that happen to carry code NOT_FOUND", async () => {
		const unbranded = Object.assign(new Error("Transient lookup"), { code: "NOT_FOUND" });
		const update = vi.fn().mockRejectedValueOnce(unbranded).mockResolvedValueOnce(undefined);
		const waits: number[] = [];

		const linked = await bindChatToPane(
			{ methods: { update } as never },
			"wses_1",
			"pane_1",
			"ses_1",
			{
				retryDelaysMs: [150, 500],
				wait: async (ms) => {
					waits.push(ms);
				},
			},
		);

		expect(linked).toBe(true);
		expect(update).toHaveBeenCalledTimes(2);
		expect(waits).toEqual([150]);
	});

	it("reports failure after exhausting retries or when panes is unavailable", async () => {
		const diskError = new Error("EPERM");
		const update = vi.fn().mockRejectedValue(diskError);
		const waits: number[] = [];
		const onFailure = vi.fn();

		const failed = await bindChatToPane(
			{ methods: { update } as never },
			"wses_1",
			"pane_1",
			"ses_1",
			{
				retryDelaysMs: [150, 500],
				wait: async (ms) => {
					waits.push(ms);
				},
				onFailure,
			},
		);

		expect(failed).toBe(false);
		expect(update).toHaveBeenCalledTimes(3);
		expect(waits).toEqual([150, 500]);
		expect(onFailure).toHaveBeenCalledWith(diskError);

		const onMissing = vi.fn();
		expect(await bindChatToPane(null, "wses_1", "pane_1", "ses_1", { onFailure: onMissing })).toBe(
			false,
		);
		expect(onMissing).toHaveBeenCalledTimes(1);
	});
});
