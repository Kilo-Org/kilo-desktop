import "@assistant-ui/react-markdown/styles/dot.css";

import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ComponentProps } from "react";

import { cn } from "../lib/utils.js";
import { composeMarkdownRenderer, type MarkdownRendererExtension } from "./markdown-extension.js";

const NO_MARKDOWN_EXTENSIONS: readonly MarkdownRendererExtension[] = [];

/**
 * Whether following `anchor` would load another document from the app's own
 * origin. The app is a single hash-routed document, so a relative or
 * root-relative link (often a file path the agent wrote) would replace it with
 * an empty page.
 */
function leavesAppDocument(anchor: HTMLAnchorElement): boolean {
	const current = anchor.ownerDocument.location;
	let target: URL;
	try {
		target = new URL(anchor.href);
	} catch {
		return false;
	}
	return (
		target.protocol === current.protocol &&
		target.host === current.host &&
		(target.pathname !== current.pathname || target.search !== current.search)
	);
}

export function MarkdownAnchor({ className, href, onClick, ...props }: ComponentProps<"a">) {
	return (
		<a
			href={href}
			className={cn(
				"aui-md-a text-primary-ink hover:text-primary-ink/80 underline underline-offset-2",
				className,
			)}
			{...props}
			onClick={(event) => {
				onClick?.(event);
				if (!event.defaultPrevented && leavesAppDocument(event.currentTarget)) {
					event.preventDefault();
				}
			}}
		/>
	);
}

export const markdownComponents = {
	h1: ({ className, node: _node, ...props }) => (
		<h1
			className={cn(
				"aui-md-h1 mt-5 mb-2 scroll-m-20 text-xl font-semibold first:mt-0 last:mb-0",
				className,
			)}
			{...props}
		/>
	),
	h2: ({ className, node: _node, ...props }) => (
		<h2
			className={cn(
				"aui-md-h2 mt-5 mb-2 scroll-m-20 text-lg font-semibold first:mt-0 last:mb-0",
				className,
			)}
			{...props}
		/>
	),
	h3: ({ className, node: _node, ...props }) => (
		<h3
			className={cn(
				"aui-md-h3 mt-4 mb-1.5 scroll-m-20 text-base font-semibold first:mt-0 last:mb-0",
				className,
			)}
			{...props}
		/>
	),
	h4: ({ className, node: _node, ...props }) => (
		<h4
			className={cn(
				"aui-md-h4 mt-3.5 mb-1 scroll-m-20 text-base font-medium first:mt-0 last:mb-0",
				className,
			)}
			{...props}
		/>
	),
	h5: ({ className, node: _node, ...props }) => (
		<h5
			className={cn("aui-md-h5 mt-3 mb-1 text-sm font-semibold first:mt-0 last:mb-0", className)}
			{...props}
		/>
	),
	h6: ({ className, node: _node, ...props }) => (
		<h6
			className={cn("aui-md-h6 mt-3 mb-1 text-sm font-medium first:mt-0 last:mb-0", className)}
			{...props}
		/>
	),
	p: ({ className, node: _node, ...props }) => (
		<p className={cn("aui-md-p my-3 leading-relaxed first:mt-0 last:mb-0", className)} {...props} />
	),
	a: ({ node: _node, ...props }) => <MarkdownAnchor {...props} />,
	blockquote: ({ className, node: _node, ...props }) => (
		<blockquote
			className={cn(
				"aui-md-blockquote border-muted-foreground/30 text-muted-foreground my-3 border-s-2 ps-4",
				className,
			)}
			{...props}
		/>
	),
	ul: ({ className, node: _node, ...props }) => (
		<ul
			className={cn(
				"aui-md-ul marker:text-muted-foreground my-3 ms-5 list-disc [&>li]:mt-1",
				className,
			)}
			{...props}
		/>
	),
	ol: ({ className, node: _node, ...props }) => (
		<ol
			className={cn(
				"aui-md-ol marker:text-muted-foreground my-3 ms-5 list-decimal [&>li]:mt-1",
				className,
			)}
			{...props}
		/>
	),
	hr: ({ className, node: _node, ...props }) => (
		<hr className={cn("aui-md-hr border-muted-foreground/20 my-3", className)} {...props} />
	),
	table: ({ className, node: _node, ...props }) => (
		<div className="aui-md-table-scroll my-3 overflow-x-auto">
			<table
				className={cn("aui-md-table w-full border-separate border-spacing-0", className)}
				{...props}
			/>
		</div>
	),
	th: ({ className, node: _node, ...props }) => (
		<th
			className={cn(
				"aui-md-th bg-foreground/10 px-3 py-1.5 text-start font-medium first:rounded-ss-lg last:rounded-se-lg [[align=center]]:text-center [[align=right]]:text-right",
				className,
			)}
			{...props}
		/>
	),
	td: ({ className, node: _node, ...props }) => (
		<td
			className={cn(
				"aui-md-td border-muted-foreground/20 border-s border-b px-3 py-1.5 text-start last:border-e [[align=center]]:text-center [[align=right]]:text-right",
				className,
			)}
			{...props}
		/>
	),
	tr: ({ className, node: _node, ...props }) => (
		<tr
			className={cn(
				"aui-md-tr m-0 border-b p-0 first:border-t [&:last-child>td:first-child]:rounded-es-lg [&:last-child>td:last-child]:rounded-ee-lg",
				className,
			)}
			{...props}
		/>
	),
	li: ({ className, node: _node, ...props }) => (
		<li className={cn("aui-md-li leading-relaxed", className)} {...props} />
	),
	strong: ({ className, node: _node, ...props }) => (
		<strong className={cn("aui-md-strong font-semibold", className)} {...props} />
	),
	sup: ({ className, node: _node, ...props }) => (
		<sup className={cn("aui-md-sup [&>a]:text-xs [&>a]:no-underline", className)} {...props} />
	),
	pre: ({ className, node: _node, ...props }) => (
		<pre
			className={cn(
				"aui-md-pre border-border-subtle bg-muted/30 overflow-x-auto rounded-xl border p-3.5 text-sm leading-relaxed",
				className,
			)}
			{...props}
		/>
	),
	code: ({ className, node: _node, ...props }) => {
		const isCodeBlock = Boolean(className?.includes("language-"));
		return (
			<code
				className={cn(
					!isCodeBlock &&
						"aui-md-inline-code bg-muted rounded-md px-1.5 py-0.5 font-mono text-[0.85em]",
					className,
				)}
				{...props}
			/>
		);
	},
} satisfies Components;

interface MarkdownBodyProps {
	readonly text: string;
	readonly components?: Components;
	readonly extensions?: readonly MarkdownRendererExtension[];
	readonly skipHtml?: boolean;
}

export function MarkdownContent({
	text,
	className,
	components,
	extensions = NO_MARKDOWN_EXTENSIONS,
	skipHtml = true,
	...props
}: Omit<ComponentProps<"div">, "children"> & MarkdownBodyProps) {
	return (
		<div className={cn("aui-md text-sm", className)} {...props}>
			<MarkdownBody
				text={text}
				{...(components ? { components } : {})}
				extensions={extensions}
				skipHtml={skipHtml}
			/>
		</div>
	);
}

/**
 * Split from `MarkdownContent` so the composed renderer is cached on
 * `components`/`extensions` alone, not on the wrapper's rest props.
 */
function MarkdownBody({
	text,
	components,
	extensions = NO_MARKDOWN_EXTENSIONS,
	skipHtml,
}: MarkdownBodyProps) {
	const renderer = composeMarkdownRenderer(
		components ? { ...markdownComponents, ...components } : markdownComponents,
		extensions,
	);
	return (
		<ReactMarkdown
			remarkPlugins={[remarkGfm, ...renderer.remarkPlugins]}
			components={renderer.components}
			skipHtml={skipHtml}
		>
			{text}
		</ReactMarkdown>
	);
}
