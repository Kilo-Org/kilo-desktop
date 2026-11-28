import { describe, expect, it, vi } from "vitest";

import { assistantMessage, idleMessage, userMessage } from "../../test/kilo2/fixtures";
import { previousUserMessage, retryFailedPrompt, userPromptText } from "./retry-failed-prompt";

const user = userMessage("  Fix the banner ", { id: "user-1" });
const step = { ...assistantMessage([]), id: "asst-1" };
const laterStep = { ...assistantMessage([]), id: "asst-2" };

describe("previousUserMessage", () => {
	it("returns the user message that starts the turn", () => {
		expect(previousUserMessage([user, step], "asst-1")).toBe(user);
		expect(previousUserMessage([user, step, idleMessage(), laterStep], "asst-2")).toBe(user);
	});

	it("returns undefined without a preceding user turn", () => {
		expect(previousUserMessage([step], "asst-1")).toBeUndefined();
		expect(previousUserMessage([user, step], "missing")).toBeUndefined();
	});
});

describe("userPromptText", () => {
	it("trims the prompt and ignores an empty one", () => {
		expect(userPromptText(user)).toBe("Fix the banner");
		expect(userPromptText(userMessage("  "))).toBeUndefined();
	});
});

describe("retryFailedPrompt", () => {
	it("retries through the turn's user message id without appending", async () => {
		const retry = vi.fn(async () => undefined);
		const append = vi.fn();

		await expect(
			retryFailedPrompt({ messages: [user, step], failedMessageId: "asst-1", retry, append }),
		).resolves.toBe(true);

		expect(retry).toHaveBeenCalledWith("user-1");
		expect(append).not.toHaveBeenCalled();
	});

	it("returns false when the failed turn is not the last one", async () => {
		const retry = vi.fn(async () => undefined);
		const append = vi.fn();
		const laterUser = userMessage("later", { id: "user-2" });

		await expect(
			retryFailedPrompt({
				messages: [user, step, laterUser],
				failedMessageId: "asst-1",
				retry,
				append,
			}),
		).resolves.toBe(false);

		expect(retry).not.toHaveBeenCalled();
		expect(append).not.toHaveBeenCalled();
	});

	it("falls back to appending the prompt when retry is absent", async () => {
		const append = vi.fn();

		await expect(
			retryFailedPrompt({ messages: [user, step], failedMessageId: "asst-1", append }),
		).resolves.toBe(true);

		expect(append).toHaveBeenCalledWith("Fix the banner");
	});

	it("propagates retry errors instead of appending", async () => {
		const retry = vi.fn(async () => {
			throw new Error("refused");
		});
		const append = vi.fn();

		await expect(
			retryFailedPrompt({ messages: [user, step], failedMessageId: "asst-1", retry, append }),
		).rejects.toThrow("refused");

		expect(append).not.toHaveBeenCalled();
	});

	it("does nothing without a user prompt", async () => {
		const append = vi.fn();
		await expect(
			retryFailedPrompt({ messages: [step], failedMessageId: "asst-1", append }),
		).resolves.toBe(false);
		expect(append).not.toHaveBeenCalled();
	});
});
