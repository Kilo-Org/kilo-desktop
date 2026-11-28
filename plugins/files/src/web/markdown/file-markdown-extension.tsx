import { useEffect, useSyncExternalStore, type ComponentType, type ReactNode } from "react";

import type {
	MarkdownElementHooks,
	MarkdownRendererExtension,
} from "@kilo-desktop/ui/lib/markdown-extension";
import { markdownIslandHtml } from "@kilo-desktop/ui/lib/markdown-islands";

import { FileLinkSuffixes } from "./file-link-suffixes.js";
import {
	resolveInlineCodeFileLink,
	resolveMarkdownFileLink,
	type MarkdownFileLinkTarget,
	type MarkdownFileWorkspaceFolder,
} from "./markdown-file-links.js";

/** Where the reference came from: a markdown link, inline code, or a path in plain text. */
export type FileReferenceKind = "link" | "code" | "text";

export interface FileMarkdownLinkProps<TContext> {
	readonly fileTarget: MarkdownFileLinkTarget;
	readonly linkContext: TContext;
	/** The parent folders that tell this file apart from another of the same name. */
	readonly parentSuffix?: string;
	/**
	 * The reference only looked like a path (a bare file name, a path in plain
	 * text): show the chip only once the file is known to exist in the workspace.
	 */
	readonly requiresWorkspaceFile?: boolean;
	/** What the reference showed, rendered in its place while it is not a chip. */
	readonly children: ReactNode;
}

const ISLAND = "kilo-files-file-link";
/** A `href` Words would drop (a `file:` URL, a Windows path) passes its URL check as this fragment. */
const FILE_HREF_PLACEHOLDER = "#kilo-files-link:";
/** The blocks whose text is searched for file references; Words hooks inner blocks first. */
const BLOCKS = ["p", "li", "td", "th", "h1", "h2", "h3", "h4", "h5", "h6"] as const;
/** Already handled, or not prose: links, code blocks, math, other islands. */
const SKIPPED = '[data-words-island], [data-markdown="code-block"], pre, svg';
const TOKEN_PATTERN = /\S+/gu;
const LEADING_PUNCTUATION = /^[([{<'"`]+/u;
const TRAILING_PUNCTUATION = /[\])}>,'"`;!?.]+$/u;
const NOT_A_BARE_FILE_NAME = /[\s`/\\:]/u;

interface IslandData {
	readonly kind: FileReferenceKind;
	readonly text: string;
	readonly workspaceDirectory: string;
	readonly relativePath: string;
	readonly line?: number;
	readonly column?: number;
	readonly check?: boolean;
}

interface Resolution {
	readonly target: MarkdownFileLinkTarget;
	readonly check: boolean;
}

function candidateBounds(token: string): { start: number; end: number } {
	const leading = token.match(LEADING_PUNCTUATION)?.[0].length ?? 0;
	let end = token.length - (token.match(TRAILING_PUNCTUATION)?.[0].length ?? 0);
	if (token.slice(leading, end).endsWith(":")) end -= 1;
	return { start: leading, end: Math.max(leading, end) };
}

function islandMarkup(kind: FileReferenceKind, text: string, { target, check }: Resolution) {
	const data: IslandData = {
		kind,
		text,
		workspaceDirectory: target.workspaceDirectory,
		relativePath: target.relativePath,
		...(target.line !== undefined ? { line: target.line } : {}),
		...(target.column !== undefined ? { column: target.column } : {}),
		...(check ? { check } : {}),
	};
	return markdownIslandHtml("span", ISLAND, { ...data }, text);
}

function islandNode(html: string): Node {
	const template = document.createElement("template");
	template.innerHTML = html;
	return template.content;
}

function readIslandData(data: Readonly<Record<string, unknown>>): IslandData | null {
	const { kind, text, workspaceDirectory, relativePath, line, column, check } = data;
	if (
		(kind !== "link" && kind !== "code" && kind !== "text") ||
		typeof text !== "string" ||
		typeof workspaceDirectory !== "string" ||
		typeof relativePath !== "string"
	) {
		return null;
	}
	return {
		kind,
		text,
		workspaceDirectory,
		relativePath,
		...(typeof line === "number" ? { line } : {}),
		...(typeof column === "number" ? { column } : {}),
		...(check === true ? { check } : {}),
	};
}

function decodedHref(anchor: Element): string | undefined {
	const href = anchor.getAttribute("href") ?? undefined;
	return href?.startsWith(FILE_HREF_PLACEHOLDER)
		? decodeURIComponent(href.slice(FILE_HREF_PLACEHOLDER.length))
		: href;
}

interface FileLinkOptions {
	readonly workspaceFolders: readonly MarkdownFileWorkspaceFolder[];
	readonly relativeTo: string | undefined;
	readonly linkifyPlainText: boolean;
}

/**
 * Turns the file references in one rendered block into chip islands: links to
 * workspace files, inline code that names one, and (with `linkifyPlainText`)
 * paths in plain text, which like a bare file name in inline code only become
 * chips once the file is known to exist. Inline code in a link stays the link's.
 */
function linkFileReferences(html: string, options: FileLinkOptions): string {
	const { workspaceFolders, relativeTo, linkifyPlainText } = options;
	const template = document.createElement("template");
	template.innerHTML = html;
	const root = template.content;
	let changed = false;
	const replace = (element: Element, kind: FileReferenceKind, text: string, found: Resolution) => {
		element.replaceWith(islandNode(islandMarkup(kind, text, found)));
		changed = true;
	};

	for (const anchor of root.querySelectorAll("a[href]")) {
		if (anchor.closest(SKIPPED)) continue;
		const target = resolveMarkdownFileLink(decodedHref(anchor), workspaceFolders, relativeTo);
		if (target) replace(anchor, "link", anchor.textContent ?? "", { target, check: false });
	}
	for (const code of root.querySelectorAll("code")) {
		if (code.closest(`${SKIPPED}, a`)) continue;
		const text = code.textContent ?? "";
		const target = resolveInlineCodeFileLink(text, workspaceFolders, relativeTo);
		if (target) {
			replace(code, "code", text, { target, check: false });
			continue;
		}
		const bare = text.trim();
		const candidate =
			linkifyPlainText && !NOT_A_BARE_FILE_NAME.test(bare)
				? resolveMarkdownFileLink(bare, workspaceFolders, relativeTo)
				: null;
		if (candidate) replace(code, "code", bare, { target: candidate, check: true });
	}
	if (linkifyPlainText && linkPlainText(root, options)) changed = true;
	return changed ? template.innerHTML : html;
}

function linkPlainText(root: DocumentFragment, options: FileLinkOptions): boolean {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const texts: Text[] = [];
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (!node.parentElement?.closest(`${SKIPPED}, a, code`)) texts.push(node as Text);
	}
	let changed = false;
	for (const node of texts) {
		const value = node.data;
		const parts: (string | Node)[] = [];
		let cursor = 0;
		for (const match of value.matchAll(TOKEN_PATTERN)) {
			const { start, end } = candidateBounds(match[0]);
			const candidate = match[0].slice(start, end);
			const target =
				candidate &&
				resolveMarkdownFileLink(candidate, options.workspaceFolders, options.relativeTo);
			if (!target) continue;
			const from = match.index + start;
			if (from > cursor) parts.push(value.slice(cursor, from));
			parts.push(islandNode(islandMarkup("text", candidate, { target, check: true })));
			cursor = match.index + end;
		}
		if (parts.length === 0) continue;
		if (cursor < value.length) parts.push(value.slice(cursor));
		node.replaceWith(...parts);
		changed = true;
	}
	return changed;
}

function ReferenceFallback({ kind, text }: { kind: FileReferenceKind; text: string }) {
	return kind === "code" ? <code data-markdown="code">{text}</code> : text;
}

function FileLinkIsland<TContext>({
	data,
	linkContext,
	suffixes,
	Link,
}: {
	readonly data: IslandData;
	readonly linkContext: TContext;
	readonly suffixes: FileLinkSuffixes;
	readonly Link: ComponentType<FileMarkdownLinkProps<TContext>>;
}) {
	const { relativePath } = data;
	useEffect(() => suffixes.register(relativePath), [suffixes, relativePath]);
	const parentSuffix = useSyncExternalStore(suffixes.subscribe, () =>
		suffixes.suffixFor(relativePath),
	);
	const fileTarget: MarkdownFileLinkTarget = {
		workspaceDirectory: data.workspaceDirectory,
		relativePath,
		...(data.line !== undefined ? { line: data.line } : {}),
		...(data.column !== undefined ? { column: data.column } : {}),
	};
	return (
		<Link
			fileTarget={fileTarget}
			linkContext={linkContext}
			{...(parentSuffix ? { parentSuffix } : {})}
			{...(data.check ? { requiresWorkspaceFile: true } : {})}
		>
			<ReferenceFallback kind={data.kind} text={data.text} />
		</Link>
	);
}

/**
 * Workspace file references in markdown as file chips (`Link`), for
 * `@pierre/words`: element hooks over each prose block replace the
 * references with React islands, and a URL transform keeps the links Words'
 * URL check would drop (`file:` URLs, Windows paths). Make one per rendered
 * markdown: it keeps the parent-folder suffixes of the chips that render in it.
 */
export function createFileMarkdownExtension<TContext>({
	workspaceFolders,
	relativeTo,
	linkifyPlainText = false,
	linkContext,
	Link,
}: {
	readonly workspaceFolders: readonly MarkdownFileWorkspaceFolder[];
	readonly relativeTo?: string;
	/** Also chip paths in plain text and bare file names in inline code, once they exist. */
	readonly linkifyPlainText?: boolean;
	readonly linkContext: TContext;
	readonly Link: ComponentType<FileMarkdownLinkProps<TContext>>;
}): MarkdownRendererExtension {
	const options: FileLinkOptions = { workspaceFolders, relativeTo, linkifyPlainText };
	const hook = (html: string) => linkFileReferences(html, options);
	const suffixes = new FileLinkSuffixes();
	return {
		components: Object.fromEntries(BLOCKS.map((block) => [block, hook])) as MarkdownElementHooks,
		urlTransform: (url, key) =>
			key === "href" && resolveMarkdownFileLink(url, workspaceFolders, relativeTo)
				? FILE_HREF_PLACEHOLDER + encodeURIComponent(url)
				: url,
		islands: {
			[ISLAND]: {
				inline: true,
				render: (raw) => {
					const data = readIslandData(raw);
					return data ? (
						<FileLinkIsland data={data} linkContext={linkContext} suffixes={suffixes} Link={Link} />
					) : null;
				},
			},
		},
	};
}
