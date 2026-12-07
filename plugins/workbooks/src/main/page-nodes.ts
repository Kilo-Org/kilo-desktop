import { KernelError } from "@kilo-desktop/kernel";

import type { PagesToolCaller } from "./pages-tools";
import type { Block } from "./section-scope";

export interface PageNodes {
	readonly revision: string;
	/** The page's top-level nodes in order, each addressable by its `node_id`. */
	readonly blocks: readonly Block[];
}

interface OutlineRead {
	readonly revision?: string;
	readonly outline?: {
		readonly entries?: readonly { readonly node_id?: string | null }[];
		readonly next_offset?: number | null;
	};
}

interface NodesRead {
	readonly revision?: string;
	readonly nodes?: readonly { readonly node_id?: string; readonly markdown?: string }[];
}

/** Pages' largest outline page and `node_ids` batch. */
const PAGE_SIZE = 100;
const ATTEMPTS = 3;

/**
 * A page's top-level nodes with their markdown, all at one revision. Pages'
 * `read_page` gives node ids only in its outline and a node's markdown only
 * when read by id, so this reads the outline, then the nodes, and starts again
 * if the page changed in between.
 */
export async function readPageNodes(
	pages: PagesToolCaller,
	target: Readonly<Record<string, string>>,
): Promise<PageNodes> {
	for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
		// One read after another: each depends on the revision the first one saw.
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const read = await readAtOneRevision(pages, target);
		if (read) return read;
	}
	throw new KernelError("CONFLICT", "The page kept changing while it was read. Try again.");
}

async function readAtOneRevision(
	pages: PagesToolCaller,
	target: Readonly<Record<string, string>>,
): Promise<PageNodes | undefined> {
	const { revision, ids } = await readOutline(pages, target);
	const markdown = new Map<string, string>();
	for (let start = 0; start < ids.length; start += PAGE_SIZE) {
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const read = (await pages.call("read_page", {
			...target,
			node_ids: ids.slice(start, start + PAGE_SIZE),
			comments: "none",
		})) as NodesRead | undefined;
		if (read?.revision !== revision) return undefined;
		for (const node of read.nodes ?? []) {
			if (node.node_id) markdown.set(node.node_id, node.markdown ?? "");
		}
	}
	return { revision, blocks: ids.map((id) => ({ node_id: id, markdown: markdown.get(id) ?? "" })) };
}

async function readOutline(
	pages: PagesToolCaller,
	target: Readonly<Record<string, string>>,
): Promise<{ revision: string; ids: string[] }> {
	const ids: string[] = [];
	let revision: string | undefined;
	let offset: number | null = 0;
	while (offset !== null) {
		// react-doctor-disable-next-line react-doctor/async-await-in-loop
		const read = (await pages.call("read_page", {
			...target,
			include_content: false,
			outline_limit: PAGE_SIZE,
			...(offset > 0 && revision ? { outline_offset: offset, revision } : {}),
		})) as OutlineRead | undefined;
		if (!read?.revision) throw new KernelError("UNAVAILABLE", "Pages didn't return the page.");
		revision ??= read.revision;
		for (const entry of read.outline?.entries ?? []) {
			// Pages leaves an id off text a merge left unmarked, until the next edit to its block.
			if (!entry.node_id) {
				throw new KernelError(
					"UNAVAILABLE",
					"Part of this page can't be edited yet. Make any change to it in Pages, then try again.",
				);
			}
			ids.push(entry.node_id);
		}
		offset = read.outline?.next_offset ?? null;
	}
	return { revision: revision!, ids };
}
