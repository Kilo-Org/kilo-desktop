import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Attachment, AttachmentFile } from "../contracts";

/** The file's own name without anything a file system reads as a path or refuses. */
function safeName(name: string) {
	const base = name.split(/[/\\]/).at(-1)!;
	const safe = base.replace(/[\p{Cc}:*?"<>|]/gu, "_").replace(/^\.+$/, "_");
	return safe || "file";
}

/** Copies of the files attached to tasks, each in a folder of its own so it keeps its name. */
export function createAttachments(storageDir: string) {
	const folder = (id: string) => path.join(storageDir, "attachments", id);
	const locate = ({ id, name }: Attachment) => path.join(folder(id), name);
	async function remove(attachments: readonly Attachment[] = []) {
		await Promise.all(
			attachments.map(({ id }) => rm(folder(id), { recursive: true, force: true })),
		);
	}
	return {
		locate,
		remove,
		async save(files: readonly AttachmentFile[] = []): Promise<Attachment[]> {
			const saved: Attachment[] = [];
			try {
				for (const { name, mime, data } of files) {
					const contents = Buffer.from(data, "base64");
					const item = { id: randomUUID(), name: safeName(name), mime, size: contents.length };
					saved.push(item);
					await mkdir(folder(item.id), { recursive: true });
					await writeFile(locate(item), contents);
				}
			} catch (error) {
				await remove(saved);
				throw error;
			}
			return saved;
		},
		async read(item: Attachment): Promise<AttachmentFile> {
			return { name: item.name, mime: item.mime, data: await readFile(locate(item), "base64") };
		},
	};
}
