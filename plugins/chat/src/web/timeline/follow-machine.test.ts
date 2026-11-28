import { describe, expect, it } from "vitest";

import {
	createFollowState,
	followAnchor,
	isFollowing,
	transitionFollow,
	type FollowEvent,
	type FollowState,
} from "./follow-machine";

const run = (events: readonly FollowEvent[], state: FollowState = createFollowState()) =>
	events.reduce(transitionFollow, state);

const scroll = (
	scrollTop: number,
	previousTop: number,
	maxScroll = 1000,
	previousMaxScroll = maxScroll,
): FollowEvent => ({
	type: "scroll",
	scrollTop,
	previousTop,
	maxScroll,
	previousMaxScroll,
});

const DETACHED = run([{ type: "detach" }]);

describe("follow-machine", () => {
	it("starts following", () => {
		expect(createFollowState()).toEqual({ type: "following", pointer: false });
		expect(isFollowing(createFollowState())).toBe(true);
	});

	it("detaches on an upward wheel or key only over overflowing content", () => {
		expect(run([{ type: "scroll.intent", upward: true, overflow: true }]).type).toBe("detached");
		expect(run([{ type: "scroll.intent", upward: true, overflow: false }]).type).toBe("following");
		expect(run([{ type: "scroll.intent", upward: false, overflow: true }]).type).toBe("following");
	});

	it("detaches when a held pointer drags the view up, not when the view shifts on its own", () => {
		expect(run([scroll(900, 1000)]).type).toBe("following");
		const dragged = run([{ type: "pointer.down" }, scroll(900, 1000)]);
		expect(dragged).toEqual({ type: "detached", pointer: true });
		expect(run([{ type: "pointer.up" }], dragged)).toEqual({ type: "detached", pointer: false });
	});

	it("does not detach a pointer scroll that ends at the end", () => {
		expect(run([{ type: "pointer.down" }, scroll(1000, 1000)]).type).toBe("following");
	});

	it("resumes following by arriving at the end", () => {
		expect(run([scroll(500, 400)], DETACHED).type).toBe("detached");
		expect(run([scroll(1000, 900)], DETACHED).type).toBe("following");
	});

	it("resumes following when the content shrinks under a view at the end", () => {
		expect(run([scroll(800, 800, 800, 1000)], DETACHED).type).toBe("following");
		expect(run([scroll(0, 0, 0, 400)], DETACHED).type).toBe("following");
	});

	it("does not resume merely by resting near the end", () => {
		expect(run([scroll(999.5, 999.5)], DETACHED)).toBe(DETACHED);
	});

	it("returns to the end on the queued frame of the current attempt only", () => {
		const returning = run([{ type: "return.start", attempt: 1 }], DETACHED);
		expect(returning).toEqual({ type: "returning", attempt: 1, pointer: false });
		expect(isFollowing(returning)).toBe(true);
		expect(run([{ type: "return.run", attempt: 0 }], returning)).toBe(returning);
		expect(run([{ type: "return.run", attempt: 1 }], returning).type).toBe("following");
		expect(run([{ type: "return.run", attempt: 1 }], DETACHED)).toBe(DETACHED);
	});

	it("follows on a programmatic jump to the end", () => {
		expect(run([{ type: "follow" }], DETACHED).type).toBe("following");
		const following = createFollowState();
		expect(run([{ type: "follow" }], following)).toBe(following);
	});

	it("holds an anchor until the reader's own input", () => {
		const anchored = run([{ type: "anchor", anchor: { key: "user:msg_3" } }]);
		expect(followAnchor(anchored)).toEqual({ key: "user:msg_3" });
		expect(isFollowing(anchored)).toBe(false);
		for (const event of [
			scroll(0, 500),
			{ type: "detach" },
			{ type: "pointer.up" },
			{ type: "contact.lost" },
		] as const) {
			expect(run([event], anchored)).toBe(anchored);
		}
		expect(run([{ type: "scroll.intent", upward: false, overflow: true }], anchored)).toEqual({
			type: "detached",
			pointer: false,
		});
		expect(run([{ type: "pointer.down" }], anchored)).toEqual({ type: "detached", pointer: true });
		expect(run([{ type: "follow" }], anchored).type).toBe("following");
		expect(run([{ type: "return.start", attempt: 3 }], anchored)).toEqual({
			type: "returning",
			attempt: 3,
			pointer: false,
		});
	});

	it("drops a held pointer when contact is lost", () => {
		expect(run([{ type: "pointer.down" }, { type: "contact.lost" }])).toEqual(createFollowState());
	});

	it("hands back the same state while nothing changes", () => {
		const following = createFollowState();
		expect(run([scroll(1000, 1000), { type: "pointer.up" }], following)).toBe(following);
		expect(run([{ type: "detach" }], DETACHED)).toBe(DETACHED);
		expect(followAnchor(following)).toBeUndefined();
	});
});
