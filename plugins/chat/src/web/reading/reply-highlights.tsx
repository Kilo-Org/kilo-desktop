import { useEffect, useRef, useState } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { useExtensions } from "@kilo-desktop/kernel/web";
import {
	buildTextIndex,
	findQuote,
	rangeOf,
	type TextQuote,
} from "@kilo-desktop/ui/lib/reading/text-anchor";

import {
	ReplyHighlight,
	type ReplyHighlightSource,
	type ReplyHighlightTarget,
} from "../../contracts";
import { replySurfaces } from "../saved/saved-anchor";

import "./reply-highlights.css";

/** The CSS Custom Highlight API name kilo.chat paints reply highlights under. */
export const REPLY_HIGHLIGHT_NAME = "kilo-reply-highlight";
/** Below saved highlights (-1) and find matches. */
export const REPLY_HIGHLIGHT_PRIORITY = -2;

const EMPTY_TARGETS: readonly ReplyHighlightTarget[] = [];
const MESSAGE_SELECTOR = "[data-message-id]";

type HighlightPainter = ReturnType<typeof createHighlightPainter>;

/**
 * Every reply-highlight painter in the window (a transcript, the Focus
 * reader) registers its own ranges under one shared highlight name, so the
 * window's highlight is their union and one painter disposing does not clear
 * another's. Like saved highlights, painting never touches the DOM.
 */
const painters = new Map<symbol, readonly Range[]>();

function highlightsSupported(): boolean {
	return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

function repaintReplyHighlights(): void {
	if (!highlightsSupported()) return;
	const ranges = [...painters.values()].flat();
	if (ranges.length === 0) {
		CSS.highlights.delete(REPLY_HIGHLIGHT_NAME);
		return;
	}
	const highlight = new Highlight(...ranges);
	highlight.priority = REPLY_HIGHLIGHT_PRIORITY;
	CSS.highlights.set(REPLY_HIGHLIGHT_NAME, highlight);
}

function createHighlightPainter() {
	const id = Symbol("reply-highlight-painter");
	return {
		paint(ranges: readonly Range[]): void {
			if (ranges.length === 0 && !painters.has(id)) return;
			if (ranges.length === 0) painters.delete(id);
			else painters.set(id, ranges);
			repaintReplyHighlights();
		},
		dispose(): void {
			if (painters.delete(id)) repaintReplyHighlights();
		},
	};
}

function sameTarget(a: ReplyHighlightTarget, b: ReplyHighlightTarget): boolean {
	return (
		a.messageId === b.messageId &&
		a.exact === b.exact &&
		(a.prefix ?? "") === (b.prefix ?? "") &&
		(a.suffix ?? "") === (b.suffix ?? "") &&
		(a.startHint ?? 0) === (b.startHint ?? 0)
	);
}

function sameTargets(a: readonly ReplyHighlightTarget[], b: readonly ReplyHighlightTarget[]) {
	return a.length === b.length && a.every((target, index) => sameTarget(target, b[index]!));
}

function isReplyHighlightTarget(value: unknown): value is ReplyHighlightTarget {
	if (typeof value !== "object" || value === null) return false;
	const target = value as Record<string, unknown>;
	return (
		typeof target["messageId"] === "string" &&
		typeof target["exact"] === "string" &&
		(target["prefix"] === undefined || typeof target["prefix"] === "string") &&
		(target["suffix"] === undefined || typeof target["suffix"] === "string") &&
		(target["startHint"] === undefined || typeof target["startHint"] === "number")
	);
}

function reportFailure(contributionKey: string, what: string, error?: unknown): void {
	const message = `[kilo.chat] Reply highlight "${contributionKey}" ${what}`;
	if (error === undefined) console.error(message);
	else console.error(message, error);
}

interface SourceEntry {
	readonly key: string;
	readonly source: ReplyHighlightSource;
	target: ReplyHighlightTarget | null;
	unsubscribe?: () => void;
}

type ReplyHighlightContribution = Contribution<typeof ReplyHighlight>;

/**
 * Sources made for one transcript context. Reused if React runs the effect
 * again for the same transcript (StrictMode's mount-cleanup-mount), so each
 * implementation is made once per transcript; a context or contribution
 * change discards the cache and makes new ones.
 */
interface SourceCache {
	readonly workSessionId: string;
	readonly chatId: string | null;
	readonly contributions: readonly ReplyHighlightContribution[];
	readonly sources: Map<string, ReplyHighlightSource | null>;
}

function sameTranscriptSources(
	cache: SourceCache | null,
	workSessionId: string,
	chatId: string | null,
	contributions: readonly ReplyHighlightContribution[],
): cache is SourceCache {
	return (
		cache !== null &&
		cache.workSessionId === workSessionId &&
		cache.chatId === chatId &&
		cache.contributions.length === contributions.length &&
		cache.contributions.every(
			(contribution, index) =>
				contribution.key === contributions[index]!.key &&
				contribution.implementation === contributions[index]!.implementation,
		)
	);
}

/**
 * Instantiates each `kilo.chat/reply-highlight` implementation once for this
 * transcript's `{ workSessionId, chatId }`, subscribes to its source and
 * returns the active targets. Failing contributions are reported and skipped;
 * equivalent targets returned as fresh objects do not update state.
 */
export function useReplyHighlightTargets(
	workSessionId: string,
	chatId: string | null,
): readonly ReplyHighlightTarget[] {
	const contributions = useExtensions(ReplyHighlight);
	const [targets, setTargets] = useState<readonly ReplyHighlightTarget[]>(EMPTY_TARGETS);
	const published = useRef<readonly ReplyHighlightTarget[]>(EMPTY_TARGETS);
	const cache = useRef<SourceCache | null>(null);

	// The cleanup unsubscribes every source this effect subscribed to.
	// react-doctor-disable-next-line react-doctor/effect-needs-cleanup
	useEffect(() => {
		let active = true;
		const context = { workSessionId, chatId };
		let cached = cache.current;
		if (!sameTranscriptSources(cached, workSessionId, chatId, contributions)) {
			cached = {
				workSessionId,
				chatId,
				contributions: [...contributions],
				sources: new Map(),
			};
			cache.current = cached;
		}
		const sources = cached.sources;
		const entries: SourceEntry[] = [];

		const read = (entry: SourceEntry) => {
			try {
				const target = entry.source.current();
				if (target === null || target === undefined) {
					entry.target = null;
				} else if (isReplyHighlightTarget(target)) {
					entry.target = target;
				} else {
					entry.target = null;
					reportFailure(entry.key, "returned an invalid target.");
				}
			} catch (error) {
				entry.target = null;
				reportFailure(entry.key, "failed to read its target.", error);
			}
		};

		for (const contribution of contributions) {
			const implementation = contribution.implementation;
			if (typeof implementation !== "function") continue;
			let source: ReplyHighlightSource | null;
			if (sources.has(contribution.key)) {
				source = sources.get(contribution.key) ?? null;
			} else {
				try {
					source = implementation(context) ?? null;
				} catch (error) {
					reportFailure(contribution.key, "failed to start.", error);
					sources.set(contribution.key, null);
					continue;
				}
				if (
					source !== null &&
					(typeof source.current !== "function" || typeof source.subscribe !== "function")
				) {
					reportFailure(contribution.key, "returned an invalid source.");
					source = null;
				}
				sources.set(contribution.key, source);
			}
			if (!source) continue;
			const entry: SourceEntry = { key: contribution.key, source, target: null };
			read(entry);
			entries.push(entry);
		}

		let live = entries;
		const publish = () => {
			if (!active) return;
			const next = live.flatMap((entry) => (entry.target ? [entry.target] : []));
			const value = next.length === 0 ? EMPTY_TARGETS : next;
			if (sameTargets(published.current, value)) return;
			published.current = value;
			setTargets(value);
		};

		const refresh = () => {
			if (!active) return;
			for (const entry of live) read(entry);
			publish();
		};

		publish();

		const subscribed: SourceEntry[] = [];
		for (const entry of entries) {
			try {
				entry.unsubscribe = entry.source.subscribe(refresh);
				subscribed.push(entry);
			} catch (error) {
				reportFailure(entry.key, "failed to subscribe.", error);
			}
		}
		live = subscribed;
		publish();

		return () => {
			active = false;
			for (const entry of subscribed) {
				try {
					entry.unsubscribe?.();
				} catch (error) {
					reportFailure(entry.key, "failed to unsubscribe.", error);
				}
			}
		};
	}, [chatId, contributions, workSessionId]);

	return targets;
}

/** The distinct message ids with an active target, for keeping them mounted. */
export function replyHighlightMessageIds(
	targets: readonly ReplyHighlightTarget[],
): readonly string[] {
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const target of targets) {
		if (!target.messageId || seen.has(target.messageId)) continue;
		seen.add(target.messageId);
		ids.push(target.messageId);
	}
	return ids.length === 0 ? EMPTY_TARGETS_MESSAGE_IDS : ids;
}

const EMPTY_TARGETS_MESSAGE_IDS: readonly string[] = [];

function quoteOfTarget(target: ReplyHighlightTarget): TextQuote {
	return {
		exact: target.exact,
		prefix: target.prefix ?? "",
		suffix: target.suffix ?? "",
		startHint:
			typeof target.startHint === "number" && Number.isFinite(target.startHint)
				? target.startHint
				: 0,
	};
}

/**
 * Paints `targets` over the reply text under `root`, cleared when there is no
 * target or the painter goes. DOM changes (windowing remounts, streaming,
 * re-renders) schedule a repaint coalesced to one per animation frame, and
 * only reindex the messages whose DOM changed.
 */
export function useReplyHighlightPainter(
	root: HTMLElement | null,
	targets: readonly ReplyHighlightTarget[],
): void {
	useEffect(() => {
		if (!root || targets.length === 0 || !highlightsSupported()) return;
		const byMessage = new Map<string, TextQuote[]>();
		for (const target of targets) {
			const quotes = byMessage.get(target.messageId);
			if (quotes) quotes.push(quoteOfTarget(target));
			else byMessage.set(target.messageId, [quoteOfTarget(target)]);
		}
		const located = new Map<string, Range[]>();
		const locate = (messageId: string) => {
			const quotes = byMessage.get(messageId);
			if (!quotes) return;
			const message = root.querySelector<HTMLElement>(
				`${MESSAGE_SELECTOR}[data-message-id="${CSS.escape(messageId)}"]`,
			);
			const surfaces = message ? replySurfaces(message) : [];
			if (surfaces.length === 0) {
				located.delete(messageId);
				return;
			}
			const index = buildTextIndex(surfaces);
			const ranges: Range[] = [];
			for (const quote of quotes) {
				const found = findQuote(index.text, quote);
				const range = found ? rangeOf(index, found.start, found.end) : null;
				if (range) ranges.push(range);
			}
			located.set(messageId, ranges);
		};
		const painter: HighlightPainter = createHighlightPainter();
		const paint = () => {
			painter.paint([...located.values()].flat());
		};
		for (const messageId of byMessage.keys()) locate(messageId);
		paint();

		let changed: Set<string> | null = new Set();
		let frame = 0;
		let disposed = false;
		const repaint = () => {
			frame = 0;
			if (disposed || !highlightsSupported()) return;
			const ids = changed ?? new Set(byMessage.keys());
			changed = new Set();
			let dirty = false;
			for (const messageId of ids) {
				if (!byMessage.has(messageId)) continue;
				locate(messageId);
				dirty = true;
			}
			if (dirty) paint();
		};
		const schedule = () => {
			if (frame || disposed) return;
			frame = requestAnimationFrame(repaint);
		};
		const observer = new MutationObserver((records) => {
			for (const record of records) {
				const target =
					record.target instanceof Element ? record.target : record.target.parentElement;
				const messageId = target?.closest<HTMLElement>(MESSAGE_SELECTOR)?.dataset["messageId"];
				if (!messageId) changed = null;
				else changed?.add(messageId);
			}
			schedule();
		});
		observer.observe(root, { childList: true, subtree: true, characterData: true });

		return () => {
			disposed = true;
			observer.disconnect();
			if (frame) cancelAnimationFrame(frame);
			painter.dispose();
		};
	}, [root, targets]);
}
