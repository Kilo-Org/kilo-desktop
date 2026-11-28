import { createContext, useContext, useEffect, useRef, type FC, type ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { useChatStore, useOlderHistory } from "../runtime/store/hooks";
import { useThreadSessionId } from "../runtime/use-optional-opencode-runtime-extras";

const OlderHistorySessionContext = createContext<string | undefined>(undefined);

/** Names the session whose older messages a transcript without its own runtime (a subagent's) loads. */
export function OlderHistorySession({
	sessionId,
	children,
}: {
	sessionId: string;
	children: ReactNode;
}) {
	return (
		<OlderHistorySessionContext.Provider value={sessionId}>
			{children}
		</OlderHistorySessionContext.Provider>
	);
}

type OlderStatus = "complete" | "available" | "loading" | "failed";

/**
 * Above the transcript while it has older messages to show: loaded ones not
 * shown yet (the store reads the history in the background), or more on the
 * server. Scrolling to it shows the next page (at once when loaded); it
 * offers the same as a button, or a retry if a read failed. While the find
 * bar searches, everything loaded is shown.
 */
export const OlderHistoryStatus: FC<{ readonly showAll?: boolean }> = ({ showAll = false }) => {
	const scoped = useContext(OlderHistorySessionContext);
	const threadSessionId = useThreadSessionId();
	const sessionId = scoped ?? threadSessionId;
	const store = useChatStore();
	const older = useOlderHistory(sessionId);
	// Hidden messages show at once, so a background read on its way doesn't hold the reader up.
	const status: OlderStatus = older.hidden > 0 ? "available" : older.server.type;

	useEffect(() => {
		if (showAll && sessionId && older.hidden > 0) store?.revealAll(sessionId);
	}, [older.hidden, sessionId, showAll, store]);
	const row = useRef<HTMLDivElement>(null);
	const loadOlder = () => {
		if (sessionId) store?.loadMore(sessionId).catch(() => undefined);
	};

	useEffect(() => {
		const element = row.current;
		if (status !== "available" || !element || !sessionId || !store) return;
		if (typeof IntersectionObserver === "undefined") return;
		const observer = new IntersectionObserver((entries) => {
			if (entries.some((entry) => entry.isIntersecting)) {
				store.loadMore(sessionId).catch(() => undefined);
			}
		});
		observer.observe(element);
		return () => observer.disconnect();
	}, [sessionId, status, store]);

	if (status === "complete") return null;

	return (
		<div
			ref={row}
			data-slot="older-history-status"
			role="status"
			className="text-muted-foreground flex items-center justify-center gap-2 py-2 text-sm"
		>
			<OlderHistoryRow status={status} onLoad={loadOlder} />
		</div>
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
				<Spinner className="size-3.5" />
				Loading earlier messages…
			</>
		);
	}
	return (
		<>
			{status === "failed" ? "Couldn't load earlier messages." : null}
			<Button variant="link" size="sm" className="h-auto p-0" onClick={onLoad}>
				{status === "failed" ? "Retry" : "Load earlier messages"}
			</Button>
		</>
	);
}
