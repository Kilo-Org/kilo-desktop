import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { PromptQueueItem } from "../../contracts";
import {
	PromptQueueViewProvider,
	type PromptQueueState,
	type PromptQueueView,
} from "../runtime/prompt-queue-view";
import { ComposerQueue } from "./composer-queue";

const items = () => page.getByTestId("kilo-composer-queue-item");
const itemText = (index: number) => items().nth(index).getByTestId("kilo-composer-queue-text");
const toggle = () => page.getByTestId("kilo-composer-queue-toggle");

/** An in-memory queue behaving as main's does for the actions the bar takes. */
function fakeQueue(texts: readonly string[]) {
	const listeners = new Set<() => void>();
	let draft: string | undefined;
	let state: PromptQueueState = {
		items: texts.map((text, index): PromptQueueItem => ({ id: `q${index}`, prompt: text, text })),
		paused: false,
		editingId: undefined,
	};
	const update = (next: Partial<PromptQueueState>) => {
		state = { ...state, ...next };
		for (const listener of listeners) listener();
	};
	const view: PromptQueueView = {
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getSnapshot: () => state,
		sendNow: vi.fn(),
		remove: vi.fn((id: string) => update({ items: state.items.filter((item) => item.id !== id) })),
		pause: () => update({ paused: true }),
		resume: () => update({ paused: false }),
		reorder: vi.fn((ids: readonly string[]) =>
			update({ items: ids.map((id) => state.items.find((item) => item.id === id)!) }),
		),
		beginEdit(id) {
			const item = state.items.find((candidate) => candidate.id === id);
			if (!item) return undefined;
			draft = item.text;
			update({ editingId: id });
			return draft;
		},
		setEditDraft: (text) => {
			draft = text;
		},
		getEditDraft: () => draft,
		commitEdit(id, text) {
			if (!text.trim()) return false;
			draft = undefined;
			update({
				editingId: undefined,
				items: state.items.map((item) => (item.id === id ? { ...item, prompt: text, text } : item)),
			});
			return true;
		},
		cancelEdit: () => {
			draft = undefined;
			update({ editingId: undefined });
		},
	};
	return { view, texts: () => state.items.map((item) => item.text) };
}

async function renderQueue(texts: readonly string[], { steerOnEnter = false } = {}) {
	const queue = fakeQueue(texts);
	render(
		<PromptQueueViewProvider view={queue.view}>
			<ComposerQueue steerOnEnter={steerOnEnter} />
		</PromptQueueViewProvider>,
	);
	await expect.element(toggle()).toHaveTextContent(`${texts.length} queued`);
	return queue;
}

afterEach(cleanup);

describe("the composer's queue", () => {
	it("shows nothing while nothing is queued", async () => {
		render(
			<PromptQueueViewProvider view={fakeQueue([]).view}>
				<ComposerQueue steerOnEnter={false} />
			</PromptQueueViewProvider>,
		);
		await expect.element(page.getByTestId("kilo-composer-queue")).not.toBeInTheDocument();
	});

	it("collapses and expands its list", async () => {
		await renderQueue(["First"]);
		await expect.element(items().getByText("First")).toBeVisible();

		await toggle().click();
		expect(items().query()).toBeNull();
		await toggle().click();

		await expect.element(items().getByText("First")).toBeVisible();
	});

	it("deletes a queued prompt", async () => {
		const queue = await renderQueue(["First", "Second"]);

		await items().first().getByTestId("kilo-composer-queue-delete").click();

		await expect.element(toggle()).toHaveTextContent("1 queued");
		expect(queue.texts()).toEqual(["Second"]);
	});

	it("pauses and resumes the queue", async () => {
		await renderQueue(["First"]);

		await page.getByTestId("kilo-composer-queue-pause").click();
		await expect.element(page.getByTestId("kilo-composer-queue-paused")).toBeVisible();

		await page.getByRole("button", { name: "Resume queue" }).click();

		await expect.element(page.getByTestId("kilo-composer-queue-paused")).not.toBeInTheDocument();
	});

	it("edits a queued prompt in place, or leaves it as it was on cancel", async () => {
		const queue = await renderQueue(["First", "Second"]);

		await items().first().getByTestId("kilo-composer-queue-edit").click();
		await expect.element(page.getByTestId("kilo-composer-queue-editing")).toBeVisible();
		await userEvent.fill(page.getByTestId("kilo-composer-queue-edit-input"), "Not this");
		await page.getByTestId("kilo-composer-queue-edit-cancel").click();
		await expect.element(itemText(0)).toHaveTextContent("First");

		await items().first().getByTestId("kilo-composer-queue-edit").click();
		await userEvent.fill(page.getByTestId("kilo-composer-queue-edit-input"), "First, edited");
		await page.getByTestId("kilo-composer-queue-edit-save").click();

		await expect.element(itemText(0)).toHaveTextContent("First, edited");
		await expect.element(page.getByTestId("kilo-composer-queue-editing")).not.toBeInTheDocument();
		expect(queue.texts()).toEqual(["First, edited", "Second"]);
	});

	it("moves a queued prompt with the keyboard", async () => {
		const queue = await renderQueue(["First", "Second"]);

		const grip = items().nth(1).getByTestId("kilo-composer-queue-grip");
		(grip.element() as HTMLElement).focus();
		await userEvent.keyboard("{ArrowUp}");

		await expect
			.element(page.getByTestId("kilo-composer-queue-announcer"))
			.toHaveTextContent("Moved to position 1 of 2");
		await expect.element(itemText(0)).toHaveTextContent("Second");
		expect(queue.view.reorder).toHaveBeenCalledWith(["q1", "q0"]);
	});

	it("sends a queued prompt now, with the Enter hint on the first", async () => {
		const queue = await renderQueue(["First", "Second"], { steerOnEnter: true });

		const sendNow = items().first().getByTestId("kilo-composer-queue-send-now");
		expect(sendNow.element().querySelector("svg")).not.toBeNull();
		expect(
			items().nth(1).getByTestId("kilo-composer-queue-send-now").element().querySelector("svg"),
		).toBeNull();
		await sendNow.click();

		expect(queue.view.sendNow).toHaveBeenCalledWith("q0");
	});
});
