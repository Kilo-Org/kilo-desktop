import { createContext, useContext } from "react";

/**
 * The transcript's scroller as the views docked to it (the conversation map,
 * the jump-to-bottom button) reach it: the viewport element, its height, and
 * jumps that go through the virtualizer, so a turn not mounted yet is still
 * found.
 */
export interface TranscriptViewport {
	readonly element: HTMLDivElement | null;
	readonly height: number;
	/** Scrolls turn `turnId` to the top; false when the transcript doesn't list it. */
	scrollToTurn(turnId: string, behavior?: ScrollBehavior): boolean;
	/** Follows the end again. */
	scrollToEnd(behavior?: ScrollBehavior): void;
	/** Whether the view is at the end. */
	readonly atEnd: boolean;
}

const NO_VIEWPORT: TranscriptViewport = {
	element: null,
	height: 0,
	scrollToTurn: () => false,
	scrollToEnd: () => undefined,
	atEnd: true,
};

export const TranscriptViewportContext = createContext<TranscriptViewport>(NO_VIEWPORT);

export const useTranscriptViewport = (): TranscriptViewport =>
	useContext(TranscriptViewportContext);
