import { describe, expect, it, vi } from "vitest";

import { attachmentMime } from "./attachment-files";
import { ComposerDraft, canSendDraft, draftPrompt } from "./composer-draft";

const notes = () => new File(["# Notes"], "notes.md", { type: "text/markdown" });

describe("attachmentMime", () => {
	it("sends images and PDFs as they are, text-like files as text/plain, and refuses binaries", async () => {
		expect(await attachmentMime(new File(["png"], "shot.png", { type: "image/png" }))).toBe(
			"image/png",
		);
		expect(await attachmentMime(new File(["%PDF"], "doc.pdf", { type: "" }))).toBe(
			"application/pdf",
		);
		expect(await attachmentMime(notes())).toBe("text/plain");
		expect(await attachmentMime(new File(["const a = 1;"], "a.ts", { type: "" }))).toBe(
			"text/plain",
		);
		expect(
			await attachmentMime(
				new File([new Uint8Array([0, 0, 0, 1])], "blob.bin", { type: "application/octet-stream" }),
			),
		).toBeUndefined();
	});
});

describe("ComposerDraft", () => {
	it("reads a file when it is added, as the data URL it is sent as", async () => {
		const draft = new ComposerDraft();
		draft.addFiles([notes()]);

		expect(draft.getSnapshot().attachments).toEqual([
			expect.objectContaining({ name: "notes.md", status: "reading" }),
		]);
		expect(canSendDraft(draft.getSnapshot())).toBe(false);

		await vi.waitFor(() => expect(draft.getSnapshot().attachments[0]?.status).toBe("ready"));
		expect(draftPrompt(draft.getSnapshot()).files).toEqual([
			{
				id: expect.any(String),
				name: "notes.md",
				mime: "text/plain",
				url: `data:text/plain;base64,${btoa("# Notes")}`,
			},
		]);
		expect(canSendDraft(draft.getSnapshot())).toBe(true);
	});

	it("shows a file it can't send as failed", async () => {
		const draft = new ComposerDraft();
		draft.addFiles([new File([new Uint8Array([0, 0, 0, 1])], "blob.bin")]);

		await vi.waitFor(() => expect(draft.getSnapshot().attachments[0]?.status).toBe("error"));
		expect(draft.getSnapshot().attachments[0]?.error).toContain(
			"is not an image, a PDF, or readable text",
		);
	});

	it("restores a prompt in place of what it holds, and empties for a send", () => {
		const draft = new ComposerDraft();
		const sent = vi.fn();
		draft.onSent(sent);
		draft.setText("old");
		draft.restore({
			text: "Fix it",
			files: [{ id: "f1", name: "a.png", mime: "image/png", url: "data:image/png;base64,AA==" }],
		});

		expect(draft.getSnapshot()).toEqual({
			text: "Fix it",
			attachments: [expect.objectContaining({ id: "f1", kind: "image", status: "ready" })],
		});
		expect(draft.takeForSend()).toEqual({
			text: "Fix it",
			files: [{ id: "f1", name: "a.png", mime: "image/png", url: "data:image/png;base64,AA==" }],
		});
		expect(draft.getSnapshot()).toEqual({ text: "", attachments: [] });
		expect(sent).toHaveBeenCalledOnce();
	});
});
