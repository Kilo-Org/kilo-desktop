import type { PagesToolCaller } from "../main/pages-tools";

/** A top-level Pages node: a heading, a paragraph, a whole list… */
interface FakeNode {
	node_id: string;
	markdown: string;
}

interface FakePage {
	id: string;
	title: string;
	projectId: string;
	nodes: FakeNode[];
	revision: number;
}

type Args = Readonly<Record<string, unknown>>;

/**
 * An in-memory stand-in for the Pages MCP tools kilo.workbooks calls, with the
 * same argument and result shapes (a Project's document is a page whose id is
 * its `document_id`). A page is a list of top-level nodes, as Pages keeps it:
 * markdown is split into nodes at blank lines (a list stays one node), node ids
 * come only from the outline and `node_ids` reads, and edits address nodes.
 * Retired tools and operations answer as Pages does, with `tool_renamed`.
 */
export class FakePages implements PagesToolCaller {
	readonly calls: { tool: string; args: Args }[] = [];
	readonly pages = new Map<string, FakePage>();
	readonly projects = new Map<
		string,
		{ documentId: string; title: string; description: string; createdAt: string }
	>();
	failOn: string | null = null;
	/** How many entries a list call returns before handing back a cursor. */
	pageSize = 50;
	#next = 0;

	async call(tool: string, args: Args): Promise<unknown> {
		this.calls.push({ tool, args });
		if (this.failOn === tool) throw new Error(`${tool} failed`);
		switch (tool) {
			case "manage_project":
				if (args.action !== "create")
					throw new Error(`FakePages doesn't know ${String(args.action)}`);
				return this.#createProject(args);
			case "create_project":
				throw new Error("tool_renamed: create_project was renamed manage_project");
			case "create_page":
				return this.#createPage(args);
			case "read_page":
				return this.#readPage(args);
			case "edit_page":
				return this.#editPage(args);
			case "list_projects":
				return this.#list(
					[...this.projects].map(([projectId, project]) => ({
						project_id: projectId,
						title: project.title,
						description: project.description,
						created_at: project.createdAt,
						url: `https://pages.test/project/${projectId}`,
					})),
					"projects",
					args,
				);
			case "list_pages":
				return this.#list(
					this.pagesOf(String(args.project_id)).map((page) => ({
						page_id: page.id,
						title: page.title,
						project_id: page.projectId,
					})),
					"pages",
					args,
				);
			default:
				throw new Error(`FakePages doesn't know ${tool}`);
		}
	}

	/** A page's markdown, nodes joined. */
	markdown(pageId: string): string {
		return this.#page(pageId)
			.nodes.map((node) => node.markdown)
			.join("\n\n");
	}

	/** A Project made outside the app (by hand, or on another machine), with empty pages. */
	addProject(title: string, description: string, pageTitles: readonly string[] = []): string {
		const { project_id: projectId } = this.#createProject({ title, description });
		for (const pageTitle of pageTitles) {
			this.#createPage({ project_id: projectId, title: pageTitle, markdown: "" });
		}
		return projectId;
	}

	documentOf(projectId: string): string {
		return this.projects.get(projectId)!.documentId;
	}

	pagesOf(projectId: string): FakePage[] {
		const documentId = this.documentOf(projectId);
		return [...this.pages.values()].filter(
			(page) => page.projectId === projectId && page.id !== documentId,
		);
	}

	#id(prefix: string) {
		this.#next += 1;
		return `${prefix}-${this.#next}`;
	}

	#createProject(args: Args) {
		const projectId = this.#id("prj");
		const documentId = this.#id("doc");
		const description = String(args.description ?? "");
		this.projects.set(projectId, {
			documentId,
			title: String(args.title),
			description,
			createdAt: new Date(Date.UTC(2026, 10, 1, 0, this.#next)).toISOString(),
		});
		this.pages.set(documentId, {
			id: documentId,
			title: String(args.title),
			projectId,
			nodes: this.#nodes(`${description}\n\n## Guidance\n\nSeeded.`),
			revision: 1,
		});
		return {
			project_id: projectId,
			document_id: documentId,
			url: `https://pages.test/project/${projectId}`,
		};
	}

	#createPage(args: Args) {
		const id = this.#id("page");
		this.pages.set(id, {
			id,
			title: String(args.title),
			projectId: String(args.project_id),
			nodes: this.#nodes(String(args.markdown ?? "")),
			revision: 1,
		});
		return { page_id: id, url: `https://pages.test/p/${id}` };
	}

	/** Markdown as top-level nodes: split at blank lines, so a list's lines stay one node. */
	#nodes(markdown: string): FakeNode[] {
		return markdown
			.split(/\n\s*\n/)
			.map((part) => part.replace(/^\n+|\s+$/g, ""))
			.filter((part) => part.trim())
			.map((part) => ({ node_id: this.#id("n"), markdown: part }));
	}

	#target(args: Args): FakePage {
		if (args.page_id) return this.#page(String(args.page_id));
		return this.#page(this.documentOf(String(args.project_id)));
	}

	#page(id: string): FakePage {
		const page = this.pages.get(id);
		if (!page) throw new Error(`no page ${id}`);
		return page;
	}

	/** One page of a list result, with `next_cursor` (an offset) while there's more. */
	#list<T>(entries: readonly T[], key: string, args: Args) {
		const start = args.cursor ? Number(args.cursor) : 0;
		const end = start + this.pageSize;
		return {
			[key]: entries.slice(start, end),
			next_cursor: end < entries.length ? String(end) : null,
		};
	}

	#readPage(args: Args) {
		const page = this.#target(args);
		const base = { page_id: page.id, title: page.title, revision: `r${page.revision}` };
		if (args.node_ids) {
			const wanted = args.node_ids as string[];
			return {
				...base,
				blocks: [],
				nodes: page.nodes
					.filter((node) => wanted.includes(node.node_id))
					.map((node) => ({ ...node })),
			};
		}
		if (args.outline_offset && args.revision !== base.revision) {
			throw new Error("read_revision_changed");
		}
		const offset = Number(args.outline_offset ?? 0);
		const limit = Number(args.outline_limit ?? 100);
		const entries = page.nodes.slice(offset, offset + limit).map((node) => ({
			node_id: node.node_id,
			type: node.markdown.startsWith("#") ? "heading" : "paragraph",
			markdown_bytes: node.markdown.length,
		}));
		const next = offset + limit < page.nodes.length ? offset + limit : null;
		const markdown = this.markdown(page.id);
		return {
			...base,
			blocks: args.include_content === false || !markdown ? [] : [{ position: "a0", markdown }],
			outline: { entries, total: page.nodes.length, offset, next_offset: next },
		};
	}

	#editPage(args: Args) {
		const page = this.#target(args);
		const scope = args.conflict_scope;
		if (scope !== "target" && args.revision !== `r${page.revision}`) {
			throw new Error("stale_revision");
		}
		for (const operation of args.operations as Record<string, unknown>[]) {
			this.#apply(page, operation);
		}
		page.revision += 1;
		return { page_id: page.id, revision: `r${page.revision}` };
	}

	#apply(page: FakePage, operation: Record<string, unknown>) {
		const indexOf = (id: unknown) => {
			const index = page.nodes.findIndex((candidate) => candidate.node_id === id);
			if (index === -1) throw new Error(`node_not_found: ${String(id)}`);
			return index;
		};
		const run = () => {
			const from = indexOf(operation.node_id);
			const to =
				operation.through_node_id === undefined ? from : indexOf(operation.through_node_id);
			if (to < from) throw new Error("invalid_delete");
			return { from, count: to - from + 1 };
		};
		switch (operation.op) {
			case "replace_nodes": {
				const markdown = String(operation.markdown ?? "");
				if (!markdown.trim()) throw new Error("invalid_replace");
				const { from, count } = run();
				page.nodes.splice(from, count, ...this.#nodes(markdown));
				return;
			}
			case "delete_node": {
				const { from, count } = run();
				page.nodes.splice(from, count);
				return;
			}
			case "insert_markdown": {
				const added = this.#nodes(String(operation.markdown));
				const at =
					operation.after_node_id === undefined
						? page.nodes.length
						: operation.after_node_id === null
							? 0
							: indexOf(operation.after_node_id) + 1;
				page.nodes.splice(at, 0, ...added);
				return;
			}
			case "replace_match": {
				const target = page.nodes[indexOf(operation.node_id)]!;
				const match = String(operation.match_text);
				if (target.markdown.split(match).length !== 2) throw new Error("invalid_edit_selector");
				const replacement = String(operation.replacement ?? operation.replacement_markdown);
				target.markdown = target.markdown.replace(match, replacement);
				return;
			}
			case "set_node": {
				const target = page.nodes[indexOf(operation.node_id)]!;
				const match = String(operation.match_text);
				const attrs = operation.attrs as { checked?: boolean };
				target.markdown = target.markdown
					.split("\n")
					.map((line) =>
						line.includes(match) && attrs.checked !== undefined
							? line.replace(/^(\s*)- \[[ x]\]/, `$1- [${attrs.checked ? "x" : " "}]`)
							: line,
					)
					.join("\n");
				return;
			}
			default:
				throw new Error(`invalid_edit_selector: unknown operation ${String(operation.op)}`);
		}
	}
}
