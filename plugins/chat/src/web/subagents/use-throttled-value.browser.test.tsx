import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useThrottledValue } from "./use-throttled-value";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

const throttled = () =>
	renderHook(({ value }) => useThrottledValue(value, 100), { initialProps: { value: 0 } });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("keeps updating while values never stop arriving, and ends on the last", () => {
	const { result, rerender } = throttled();
	for (let value = 1; value <= 10; value++) {
		rerender({ value });
		wait(30);
	}
	expect(result.current).toBeGreaterThan(0);
	expect(result.current).toBeLessThan(10);

	wait(100);
	expect(result.current).toBe(10);
});

it("shows a value that arrives in the same render as the one before it", () => {
	const { result, rerender } = throttled();
	rerender({ value: 1 });
	act(() => {
		vi.advanceTimersByTime(100);
		rerender({ value: 2 });
	});

	wait(100);
	expect(result.current).toBe(2);
});
