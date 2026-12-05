import { useEffect, useRef, type FC } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Marker, MarkerContent, MarkerIcon } from "@kilo-desktop/ui/components/marker";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { useChatStore, useOlderHistory } from "../runtime/store/hooks";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useTranscriptViewport } from "./transcript-viewport";

type OlderStatus = "complete" | "available" | "loading" | "failed";

/**
 * Above the transcript while it has older messages to show: loaded ones not
 * shown yet (the store reads the history in the background), or more on the
 * server. Scrolling to it shows the next page (at once when loaded); it
 * offers the same as a button, or a retry if a read failed. While the find
 * bar searches, everything loaded is shown.
 */
export const OlderHistoryStatus: FC<{ readonly showAll?: boolean }> = ({ showAll = false }) => {
	const sessionId = useChatSessionId();
	const store = useChatStore();
	const older = useOlderHistory(sessionId);
	// Hidden messages show at once, so a background read on its way doesn't hold the reader up.
	const status: OlderStatus = older.hidden > 0 ? "available" : older.server.type;

	useEffect(() => {
		if (showAll && sessionId && older.hidden > 0) store?.revealAll(sessionId);
	}, [older.hidden, sessionId, showAll, store]);
	const viewport = useTranscriptViewport().element;
	const row = useRef<HTMLDivElement>(null);
	const loadOlder = () => {
		if (sessionId) store?.loadMore(sessionId).catch(() => undefined);
	};

	useEffect(() => {
		const element = row.current;
		if (status !== "available" || !element || !viewport || !sessionId || !store) return;
		if (typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting && entry.intersectionRatio > 0)) {
					store.loadMore(sessionId).catch(() => undefined);
				}
			},
			{ root: viewport, threshold: 0.01 },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [sessionId, status, store, viewport]);

	if (status === "complete") return null;

	return (
		<Marker
			ref={row}
			data-slot="older-history-status"
			role="status"
			className="justify-center py-2"
		>
			<OlderHistoryRow status={status} onLoad={loadOlder} />
		</Marker>
	);
};

function OlderHistoryRow({
	status,
	onLoad,
}: {
	status: Exclude<OlderStatus, "complete">;
	onLoad: () => void;
}) {
	if (status === "loading") {
		return (
			<>
				<MarkerIcon className="flex items-center justify-center">
					<Spinner className="size-3.5" />
				</MarkerIcon>
				<MarkerContent>Loading earlier messages…</MarkerContent>
			</>
		);
	}
	return (
		<MarkerContent className="flex items-center gap-2">
			{status === "failed" ? "Couldn't load earlier messages." : null}
			<Button variant="link" size="sm" className="h-auto p-0" onClick={onLoad}>
				{status === "failed" ? "Retry" : "Load earlier messages"}
			</Button>
		</MarkerContent>
	);
}
