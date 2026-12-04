import { describe, expect, it } from "vitest";

import { TERMINAL_PROTOCOL_VERSION } from "./session";
import { terminalFrameFocusSchema, terminalFrameHostMessageSchema } from "./frame";

describe("terminal frame wire contract", () => {
	it("validates versioned messages sent by the frame", () => {
		const ready = {
			type: "terminal:ready",
			protocolVersion: TERMINAL_PROTOCOL_VERSION,
		};
		expect(terminalFrameHostMessageSchema.safeParse(ready).success).toBe(true);
		expect(
			terminalFrameHostMessageSchema.safeParse({
				...ready,
				protocolVersion: TERMINAL_PROTOCOL_VERSION + 1,
			}).success,
		).toBe(false);
	});

	it("validates versioned focus messages sent to the frame", () => {
		const focus = {
			type: "terminal:focus",
			protocolVersion: TERMINAL_PROTOCOL_VERSION,
		};
		expect(terminalFrameFocusSchema.safeParse(focus).success).toBe(true);
		expect(
			terminalFrameFocusSchema.safeParse({
				...focus,
				protocolVersion: TERMINAL_PROTOCOL_VERSION + 1,
			}).success,
		).toBe(false);
	});
});
