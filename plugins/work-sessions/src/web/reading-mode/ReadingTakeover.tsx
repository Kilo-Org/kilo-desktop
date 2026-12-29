import { useEffect, useLayoutEffect, useState, useSyncExternalStore, type FC } from "react";

import type { TakeoverProps } from "@kilo-desktop/plugin-shell/contracts";
import { FocusReader } from "@kilo-desktop/ui/components/reading/focus-reader";
import { ReadingControl } from "@kilo-desktop/ui/components/reading/reading-control";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { rememberExcerpt } from "@kilo-desktop/ui/lib/reading/excerpts";
import {
	readingBackgroundStyle,
	resolveReadingBackground,
} from "@kilo-desktop/ui/lib/reading/reading-theme";
import { READING_DIMMING_PERCENT } from "@kilo-desktop/ui/lib/reading/settings";
import { readingTypography } from "@kilo-desktop/ui/lib/reading/typography";

import { useReadingPreferences } from "./reading-preferences";
import type { WindowReading } from "./window-reading";

/**
 * The reading mode take-over: the reader over the whole window, holding the
 * container the pane being read portals its content into. It holds the
 * visit while mounted and closes itself whenever there is none, so the
 * window is never left covered by an empty take-over.
 */
export function createReadingTakeover(reading: WindowReading): FC<TakeoverProps> {
	return (props) => <ReadingTakeover {...props} reading={reading} />;
}

function ReadingTakeover({ close, reading }: TakeoverProps & { readonly reading: WindowReading }) {
	const { controller } = reading;
	const session = useSyncExternalStore(controller.subscribe, controller.session);
	const preferences = useReadingPreferences(reading);
	const [container, setContainer] = useState<HTMLDivElement | null>(null);
	const sessionId = session?.id ?? null;
	const closeRef = useLatestRef(close);
	useLayoutEffect(() => {
		controller.setContainer(container);
	}, [container, controller]);
	useEffect(() => {
		if (sessionId === null) {
			closeRef.current();
			return;
		}
		return controller.hold(sessionId);
	}, [closeRef, controller, sessionId]);
	if (!session) return null;

	const { target, paneId } = session;
	const offer = reading.offerOf(paneId);
	const theme = readingBackgroundStyle(
		resolveReadingBackground(preferences.settings, preferences.appMode),
	);
	return (
		<FocusReader
			key={session.id}
			theme={theme}
			scheme={theme.scheme}
			typography={readingTypography("focus", preferences.settings)}
			dimming={preferences.settings.dimOtherParagraphs ? READING_DIMMING_PERCENT : 0}
			initialBlock={(blocks) => offer?.blockOf?.(target, blocks) ?? target.block}
			onExit={(request) => void controller.exit(request)}
			onFocusChange={(index, block) =>
				controller.focusedBlock(index, (block && offer?.targetOf?.(block)) ?? undefined)
			}
			onCopy={(text) => rememberExcerpt(text, target.kind)}
			onVisitEnd={(summary) => reading.visitEnded(summary)}
			control={
				<ReadingControl
					settings={preferences.settings}
					onChange={preferences.update}
					appMode={preferences.appMode}
					onOpenChange={(open) => {
						if (open) reading.track("reading-control-opened", { surface: "focus" });
					}}
					qaId="reading-mode"
					{...(preferences.presets ? { presets: preferences.presets } : {})}
				/>
			}
			toastSlot={reading.setToastSlot}
		>
			<div
				ref={setContainer}
				data-qa-id="reading-mode-content"
				data-focus-target={target.kind}
				data-shiki-theme={theme.shiki}
			/>
		</FocusReader>
	);
}
