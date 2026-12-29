import { createContext, use, type ReactNode } from "react";

import type { DomainObjectAccess, PluginSdk } from "@kilo-desktop/kernel";
import {
	ReadingMode,
	type PaneReading,
	type ReadingNow,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { countBucket } from "@kilo-desktop/ui/lib/reading/buckets";

import type { ChatSaved } from "../saved/chat-saved";
import { readingTelemetry, type TrackReading } from "./reading-telemetry";

const ROUND_TRIP_MS = 10 * 60_000;

/** The Reading Mode surfaces kilo.chat's panes offer. */
const isChatSurface = ({ surface }: ReadingNow) => surface === "reply" || surface === "plan";

/**
 * What kilo.chat adds to Reading Mode (`kilo.work-sessions/reading-mode`) in
 * a window: Saved, and noticing a round trip (leaving to send a prompt, then
 * reading again).
 */
export class ChatReading {
	readonly track: TrackReading;
	/** Saving reply text and bookmarks (set once Saved is activated in this window). */
	saved: ChatSaved | undefined;
	#lastExit: { at: number; workSessionId: string; copied: boolean; prompts: number } | null = null;

	constructor(readonly sdk: PluginSdk) {
		this.track = readingTelemetry(sdk);
	}

	/** Leaves Reading Mode, whatever is being read. */
	async leave(): Promise<void> {
		await this.sdk.domainObjects.get(ReadingMode)?.methods.exit(undefined);
	}

	/** A prompt was sent: counts towards a round trip back into Reading Mode. */
	notePromptSent(workSessionId: string): void {
		if (this.#lastExit?.workSessionId === workSessionId) this.#lastExit.prompts += 1;
	}

	entered(reading: ReadingNow): void {
		const last = this.#lastExit;
		const now = Date.now();
		if (!isChatSurface(reading) || last?.workSessionId !== reading.workSessionId) return;
		if (last.prompts === 0 || now - last.at >= ROUND_TRIP_MS) return;
		this.track("focus-round-trip", {
			secondsInChat: Math.round((now - last.at) / 1000),
			promptsSent: countBucket(last.prompts),
			copiedInFocus: last.copied,
		});
	}

	exited(reading: ReadingNow & { copied: boolean }): void {
		if (!isChatSurface(reading)) return;
		const { workSessionId, copied } = reading;
		this.#lastExit = { at: Date.now(), workSessionId, copied, prompts: 0 };
	}
}

/** Starts kilo.chat's part of Reading Mode in a window. */
export function activateChatReading(
	sdk: PluginSdk,
	domainObjects?: DomainObjectAccess,
): ChatReading {
	const reading = new ChatReading(sdk);
	let stops: (() => void)[] = [];
	domainObjects?.track(ReadingMode, {
		added: (mode) => {
			stops = [
				mode.on("entered", (event) => reading.entered(event)),
				mode.on("exited", (event) => reading.exited(event)),
			];
		},
		removed: () => stops.forEach((stop) => stop()),
	});
	return reading;
}

interface ChatReadingContextValue {
	readonly reading: ChatReading;
	/** Reading Mode for this pane; undefined where the window has none (a pop-out). */
	readonly pane: PaneReading | undefined;
	readonly workSessionId: string;
	readonly paneId: string;
	/** The chat the pane shows, null while a draft. */
	readonly chatId: string | null;
}

const ChatReadingContext = createContext<ChatReadingContextValue | null>(null);

/** Gives a pane's transcript or plan its window's reading and its own identity. */
export function ChatReadingProvider({
	reading,
	pane,
	workSessionId,
	paneId,
	chatId = null,
	children,
}: {
	reading: ChatReading | undefined;
	pane: PaneReading | undefined;
	workSessionId: string;
	paneId: string;
	chatId?: string | null;
	children: ReactNode;
}) {
	const value = reading ? { reading, pane, workSessionId, paneId, chatId } : null;
	return <ChatReadingContext value={value}>{children}</ChatReadingContext>;
}

export function useChatReading(): ChatReadingContextValue | null {
	return use(ChatReadingContext);
}
