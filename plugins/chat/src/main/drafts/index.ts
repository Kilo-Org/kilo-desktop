import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { Panes, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	CHAT_PLUGIN_ID,
	Drafts,
	type DraftSelection,
	type WorkSessionDrafts,
} from "../../contracts";

/**
 * The `drafts` domain object: unsent composer text (and optional initial
 * agent/model pre-selection) by work session and agent pane, plus the New
 * Session page's own draft, in main so the composer starts from it in any
 * window. In memory only, as before. A removed work session or closed pane
 * takes its drafts with it.
 */
export function activateDrafts(sdk: PluginSdk): void {
	sdk.domainObjects.provide(Drafts, (ctx) => ({
		initialState: { drafts: {} },
		methods: {
			setText: ({ workSessionId, paneId, text }, caller) => {
				if (caller.pluginId !== CHAT_PLUGIN_ID) {
					throw new KernelError("PERMISSION_DENIED", "Only kilo.chat keeps composer drafts.");
				}
				if (!workSessionId) {
					const next = text || undefined;
					if (ctx.state.newSession === next) return;
					const { newSession: _previous, ...rest } = ctx.state;
					ctx.setState(next ? { ...rest, newSession: next } : rest);
					return;
				}
				const { [workSessionId]: previous, ...others } = ctx.state.drafts;
				const next = withDraft(previous, paneId, text);
				if (sameDrafts(previous, next)) return;
				ctx.setState({
					...ctx.state,
					drafts: next ? { ...others, [workSessionId]: next } : others,
				});
			},
			setSelection: ({ workSessionId, paneId, selection }, caller) => {
				if (caller.pluginId !== CHAT_PLUGIN_ID) {
					throw new KernelError("PERMISSION_DENIED", "Only kilo.chat keeps composer drafts.");
				}
				const { [workSessionId]: previous, ...others } = ctx.state.drafts;
				const next = withSelection(previous, paneId, selection);
				if (sameDrafts(previous, next)) return;
				ctx.setState({
					...ctx.state,
					drafts: next ? { ...others, [workSessionId]: next } : others,
				});
			},
		},
		start() {
			let stopSessions = () => {};
			ctx.domainObjects.track(WorkSessions, {
				added: (workSessions) => {
					const prune = () => {
						const live = new Set(
							workSessions.getState().workSessions.map((workSession) => workSession.id),
						);
						const drafts = ctx.state.drafts;
						if (Object.keys(drafts).every((id) => live.has(id))) return;
						ctx.setState({
							...ctx.state,
							drafts: Object.fromEntries(Object.entries(drafts).filter(([id]) => live.has(id))),
						});
					};
					stopSessions = workSessions.subscribe(prune);
				},
				removed: () => stopSessions(),
			});
			let stopPanes = () => {};
			ctx.domainObjects.track(Panes, {
				added: (panes) => {
					stopPanes = panes.on("closed", ({ workSessionId, pane }) => {
						const previous = ctx.state.drafts[workSessionId];
						if (!previous?.paneSelections?.[pane.id]) return;
						const { [workSessionId]: _dropped, ...others } = ctx.state.drafts;
						const next = withSelection(previous, pane.id, null);
						ctx.setState({
							...ctx.state,
							drafts: next ? { ...others, [workSessionId]: next } : others,
						});
					});
				},
				removed: () => stopPanes(),
			});
		},
	}));
}

function packDrafts(
	text: string,
	panes: Record<string, string> | undefined,
	paneSelections: Record<string, DraftSelection> | undefined,
): WorkSessionDrafts | undefined {
	const hasPanes = panes !== undefined && Object.keys(panes).length > 0;
	const hasSelections = paneSelections !== undefined && Object.keys(paneSelections).length > 0;
	if (!text && !hasPanes && !hasSelections) return undefined;
	return {
		text,
		...(hasPanes ? { panes } : {}),
		...(hasSelections ? { paneSelections } : {}),
	};
}

/** A work session's drafts with the pane's (or the work session's own) text set; undefined once all are empty. */
function withDraft(
	current: WorkSessionDrafts | undefined,
	paneId: string | undefined,
	text: string,
): WorkSessionDrafts | undefined {
	const ownText = paneId ? (current?.text ?? "") : text;
	const panes = { ...current?.panes };
	if (paneId && text) panes[paneId] = text;
	else if (paneId) delete panes[paneId];
	return packDrafts(ownText, panes, current?.paneSelections);
}

function withSelection(
	current: WorkSessionDrafts | undefined,
	paneId: string,
	selection: DraftSelection | null,
): WorkSessionDrafts | undefined {
	const paneSelections = { ...current?.paneSelections };
	const normalized =
		selection && (selection.agent !== undefined || selection.model !== undefined)
			? {
					...(selection.agent !== undefined ? { agent: selection.agent } : {}),
					...(selection.model !== undefined ? { model: selection.model } : {}),
				}
			: null;
	if (normalized) paneSelections[paneId] = normalized;
	else delete paneSelections[paneId];
	return packDrafts(current?.text ?? "", current?.panes, paneSelections);
}

function sameDrafts(a: WorkSessionDrafts | undefined, b: WorkSessionDrafts | undefined): boolean {
	return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
