import { useEffect, useRef, useSyncExternalStore } from "react";

import { useLatestRef } from "../../hooks/use-latest-ref";
import type { ReadingBlock } from "./blocks";
import type { FocusEntryContext, FocusEntrySource, FocusTargetBase } from "./focus-controller";

/** How a pane's content is read, given while the pane is mounted. */
export interface ReadablePane<TTarget extends FocusTargetBase = FocusTargetBase> {
	/** Whether there is anything to read. */
	available(): boolean;
	/** The block nearest the middle of what the pane shows, where the shortcut starts. */
	targetNearMiddle(): TTarget | null;
	/** Scrolls the pane to where reading stopped. */
	reveal(target: TTarget): void;
	/** What reading from `target` covers, for telemetry. */
	entryContext(target: TTarget): FocusEntryContext;
	/** Finds `target` among all the blocks shown, when they are more than its own; else `target.block`. */
	blockOf?(target: TTarget, blocks: readonly ReadingBlock[]): number;
	/** The target a shown block belongs to, when more than the entered one is shown. */
	targetOf?(block: ReadingBlock): TTarget | null;
}

/** This pane being read: where to portal its content. */
export interface PaneReadingView {
	readonly target: FocusTargetBase;
	/** Null until the take-over has mounted. */
	readonly container: HTMLElement | null;
	/** Where a toast shows in place of the reader's hint. */
	readonly toastSlot: HTMLElement | null;
}

/**
 * Reading Mode for one pane. The pane keeps rendering its own content, into
 * the view's container, so it keeps its providers and keeps streaming.
 */
export interface PaneReading {
	/** Offers the pane's content until the returned function is called. */
	offer<TTarget extends FocusTargetBase>(pane: ReadablePane<TTarget>): () => void;
	/** What the pane offers changed (a first reply arrived). */
	changed(): void;
	enter<TTarget extends FocusTargetBase>(target: TTarget, source: FocusEntrySource): Promise<void>;
	/** Stable between changes; null while another pane, or nothing, is read. */
	view(): PaneReadingView | null;
	subscribe(listener: () => void): () => void;
	/** A reply finished while it was being read, for telemetry. */
	noteFinished(): void;
}

const noSubscribe = () => () => {};
const noView = () => null;

/** Where to portal the pane's content while it is being read; null otherwise. */
export function usePaneReadingView(reading: PaneReading | undefined): PaneReadingView | null {
	return useSyncExternalStore(reading?.subscribe ?? noSubscribe, reading?.view ?? noView);
}

/** Offers a pane's content to Reading Mode while it is mounted. */
export function useReadablePane<TTarget extends FocusTargetBase>(
	reading: PaneReading | undefined,
	options: Omit<ReadablePane<TTarget>, "available"> & { readonly available: boolean },
): void {
	const latest = useLatestRef(options);
	const { available } = options;
	useEffect(() => {
		if (!reading) return;
		const pane: ReadablePane<TTarget> = {
			available: () => latest.current.available,
			targetNearMiddle: () => latest.current.targetNearMiddle(),
			reveal: (target) => latest.current.reveal(target),
			entryContext: (target) => latest.current.entryContext(target),
			blockOf: (target, blocks) => latest.current.blockOf?.(target, blocks) ?? target.block,
			targetOf: (block) => latest.current.targetOf?.(block) ?? null,
		};
		// Registers the pane for as long as it is mounted; no state goes up.
		// react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent
		return reading.offer(pane);
	}, [latest, reading]);
	// Reading Mode asks what a pane offers when told it changed (a first reply arrived).
	const announced = useRef(available);
	useEffect(() => {
		if (announced.current === available) return;
		announced.current = available;
		reading?.changed();
	}, [available, reading]);
}
