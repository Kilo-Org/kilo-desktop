import { createContext, useContext } from "react";

/**
 * The transcript's scroll viewport as the views docked to it (the
 * conversation map) lay themselves out against it: the element and its
 * height. Scrolling goes through `useMessageScroller`.
 */
export interface TranscriptViewport {
	readonly element: HTMLDivElement | null;
	readonly height: number;
}

const NO_VIEWPORT: TranscriptViewport = { element: null, height: 0 };

export const TranscriptViewportContext = createContext<TranscriptViewport>(NO_VIEWPORT);

export const useTranscriptViewport = (): TranscriptViewport =>
	useContext(TranscriptViewportContext);
