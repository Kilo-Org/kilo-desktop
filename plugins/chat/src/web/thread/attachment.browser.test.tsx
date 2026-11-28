import type { SessionMessageUser } from "@kilocode/client";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { userMessage } from "../../test/kilo2/fixtures";
import { outboxFiles, userMessageFiles, UserMessageAttachments } from "./attachment";

const PNG = "data:image/png;base64,iVBORw0KGgo=";

afterEach(cleanup);

describe("user message files", () => {
	it("reads a stored message's files as URLs", () => {
		const message = userMessage("Look", {
			files: [
				{ mime: "image/png", name: "shot.png", data: "iVBORw0KGgo=", source: { type: "data" } },
				{ mime: "text/plain", data: "", source: { type: "uri", uri: "file:///notes.txt" } },
			],
		} as unknown as Partial<SessionMessageUser>);

		expect(userMessageFiles(message)).toEqual([
			{ id: `${message.id}:0`, name: "shot.png", mime: "image/png", url: PNG },
			{ id: `${message.id}:1`, name: "file", mime: "text/plain", url: "file:///notes.txt" },
		]);
	});

	it("reads an outbox prompt's image and file parts, skipping text", () => {
		expect(
			outboxFiles("c1", [
				{ type: "text", text: "Look" },
				{ type: "image", image: PNG, filename: "shot.png" },
				{ type: "file", data: "data:text/plain;base64,aGk=", mimeType: "text/plain" },
			]),
		).toEqual([
			{ id: "c1:0", name: "shot.png", mime: "image/png", url: PNG },
			{ id: "c1:1", name: "file", mime: "text/plain", url: "data:text/plain;base64,aGk=" },
		]);
	});
});

describe("UserMessageAttachments", () => {
	it("shows images as previews that open the viewer, and files as named tiles", async () => {
		render(
			<UserMessageAttachments
				files={[
					{ id: "m:0", name: "shot.png", mime: "image/png", url: PNG },
					{ id: "m:1", name: "notes.txt", mime: "text/plain", url: "file:///notes.txt" },
				]}
			/>,
		);

		await expect.element(page.getByRole("button", { name: "Image attachment" })).toBeVisible();
		await expect.element(page.getByAltText("Attachment preview")).toHaveAttribute("src", PNG);
		await expect.element(page.getByRole("button", { name: "File attachment" })).toBeVisible();
		await expect.element(page.getByText("notes.txt")).toBeVisible();

		await page.getByRole("button", { name: "Image attachment" }).click();
		await expect.element(page.getByRole("dialog")).toBeVisible();
	});
});
