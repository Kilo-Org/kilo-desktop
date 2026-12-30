import {
	KernelWindows,
	type DomainObjectContext,
	type DomainObjectProvider,
	type DomainObjectState,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	UNSCOPED_WORKSPACE_FOCUS,
	WorkSessions,
	WorkSessionsView,
	WorkSessionNavigation,
	type WorkSessionNavigationState,
} from "../../contracts";
import { requestLauncherFocus } from "../home/launcher-focus";
import { matchesWorkspaceFocus } from "../shared/workspace-focus";
import { detachedViewWindows } from "../views/view-windows";
import {
	readOpenWorkSession,
	readSavedFocus,
	writeOpenWorkSession,
	writeSavedFocus,
} from "./saved-navigation";

export interface NavigationControls {
	readonly provider: DomainObjectProvider<typeof WorkSessionNavigation>;
	readonly ctx: DomainObjectContext<typeof WorkSessionNavigation>;
	/** Shows a view in place even while its window is still closing (docking). */
	showInPlace(view: string): void;
}

export interface NavigationOptions {
	/** Shows or opens a pane of the kind in the open work session (see `WorkSessionNavigation.openPane`). */
	readonly openPane: (
		workSessionId: string,
		kind: string,
		placement: "tab" | "group" | undefined,
	) => Promise<void>;
	/** Lays out a work session just created with the default layout; never rejects. */
	readonly applyDefaultLayout: (workSessionId: string) => Promise<void>;
	/** With no work session open: starts one from the New Session page with a pane of the kind. */
	readonly startWithPane: (kind: string) => void;
}

/**
 * The window's `WorkSessionNavigation`: where it is. Only the
 * workspace focus is remembered (per window, in localStorage); every launch
 * opens on the New Session page with no work session or view shown. Only a
 * reload of the same window reopens the work session it had open, moving the
 * focus as opening it does. Opening
 * or closing a work session, or showing a work sessions view, also brings the
 * window back to the home view. Opening a work session the list's workspace
 * focus hides (one started in another workspace from the New Session page, or
 * found by search) moves the focus to its workspace, so the open work session
 * is always in the list. Main asks for a work session to be opened with
 * `WorkSessions`' `open-requested`. An open work session deleted elsewhere is let go;
 * `detachedViews` follows the work sessions view windows open on
 * `kernel/windows`; `workSessionActive` / `workSessionsViewShown` /
 * `workspaceActive` / `paneTargetActive` follow what the window shows (a work
 * session behind a work sessions view is not active). A view no plugin
 * contributes (its plugin is off, or not activated yet) shows nothing, as in
 * `WorkSessionsMain`, so the keys treat it as absent without forgetting it.
 */
export function provideWorkSessionNavigation(
	sdk: PluginSdk,
	options: NavigationOptions,
): NavigationControls {
	const windowId = sdk.windowId ?? "main";
	let windowCtx: DomainObjectContext<typeof WorkSessionNavigation> | undefined;
	const provider: DomainObjectProvider<typeof WorkSessionNavigation> = sdk.domainObjects.provide(
		WorkSessionNavigation,
		(ctx) => {
			windowCtx = ctx;
			let reopened = readOpenWorkSession(windowId);
			return {
				initialState: {
					workspaceFocus: readSavedFocus(windowId),
					activeWorkSessionId: reopened,
					view: null,
					detachedViews: [],
				},
				methods: {
					setWorkspaceFocus: ({ workspaceFocus }) => update({ workspaceFocus }),
					openWorkSession: async ({ workSessionId, applyDefaultLayout }) => {
						if (applyDefaultLayout) await options.applyDefaultLayout(workSessionId);
						openWorkSession(workSessionId);
					},
					closeWorkSession: () => {
						update({ activeWorkSessionId: null, view: null });
						goHome();
						requestLauncherFocus();
					},
					showView: ({ view }) => {
						const windowOfView = view && detachedWindowId(view);
						if (windowOfView) {
							void ctx.domainObjects
								.get(KernelWindows)
								?.methods.focus({ windowId: windowOfView })
								.catch(() => undefined);
							return;
						}
						update({ view });
						goHome();
					},
					openPane: async ({ kind, placement }) => {
						const workSessionId = ctx.state.activeWorkSessionId;
						if (workSessionId) await options.openPane(workSessionId, kind, placement);
						else options.startWithPane(kind);
					},
				},
				start() {
					publishKeys(ctx.state);
					ctx.extensions.subscribe(WorkSessionsView, () => publishKeys(ctx.state));
					ctx.domainObjects.track(WorkSessions, {
						added(workSessions) {
							const forgetMissing = ({
								workSessions: list,
							}: DomainObjectState<typeof WorkSessions>) => {
								const active = ctx.state.activeWorkSessionId;
								if (active && !list.some((workSession) => workSession.id === active)) {
									update({ activeWorkSessionId: null });
								}
							};
							forgetMissing(workSessions.getState());
							if (reopened && ctx.state.activeWorkSessionId === reopened) {
								update(revealing(reopened));
							}
							reopened = null;
							workSessions.subscribe(forgetMissing);
							workSessions.on("open-requested", ({ workSessionId }) =>
								openWorkSession(workSessionId),
							);
						},
						removed() {},
					});
					ctx.domainObjects.track(KernelWindows, {
						added(windows) {
							const follow = (state: DomainObjectState<typeof KernelWindows>) => {
								const views = detachedViewWindows(state).map((entry) => entry.view);
								const current = ctx.state.detachedViews;
								if (
									views.length === current.length &&
									views.every((view, i) => view === current[i])
								) {
									return;
								}
								ctx.setState({ ...ctx.state, detachedViews: views });
							};
							follow(windows.getState());
							windows.subscribe(follow);
						},
						removed() {
							if (ctx.state.detachedViews.length > 0) {
								ctx.setState({ ...ctx.state, detachedViews: [] });
							}
						},
					});
				},
			};
		},
	);

	function openWorkSession(workSessionId: string): void {
		update({ activeWorkSessionId: workSessionId, view: null, ...revealing(workSessionId) });
		goHome();
	}

	/** The focus that shows `workSessionId` in the list, when the current one hides it. */
	function revealing(workSessionId: string): Partial<WorkSessionNavigationState> {
		const { workspaceFocus } = windowCtx!.state;
		const workSession = windowCtx!.domainObjects
			.get(WorkSessions)
			?.getState()
			.workSessions.find((candidate) => candidate.id === workSessionId);
		if (!workSession || matchesWorkspaceFocus(workSession.workspaceId, workspaceFocus)) return {};
		return { workspaceFocus: workSession.workspaceId ?? UNSCOPED_WORKSPACE_FOCUS };
	}

	function detachedWindowId(view: string): string | null {
		const windows = windowCtx!.domainObjects.get(KernelWindows)?.getState();
		return (
			(windows && detachedViewWindows(windows).find((entry) => entry.view === view)?.windowId) ??
			null
		);
	}
	function goHome(): void {
		void windowCtx!.domainObjects
			.get(Navigation)
			?.methods.goHome({})
			.catch(() => undefined);
	}
	function update(patch: Partial<WorkSessionNavigationState>): void {
		const next = { ...windowCtx!.state, ...patch };
		windowCtx!.setState(next);
		writeSavedFocus(windowId, next.workspaceFocus);
		writeOpenWorkSession(windowId, next.activeWorkSessionId);
		publishKeys(next);
	}
	function viewShown(view: string | null): boolean {
		return view !== null && sdk.extensions.list(WorkSessionsView).some(({ key }) => key === view);
	}
	function publishKeys(state: WorkSessionNavigationState): void {
		const shown = viewShown(state.view);
		sdk.context.set("workSessionActive", state.activeWorkSessionId !== null && !shown);
		sdk.context.set("workSessionsViewShown", shown);
		// With no work session open and no work sessions view, the window shows the New Session page.
		sdk.context.set("paneTargetActive", !shown);
		sdk.context.set("workspaceActive", state.workspaceFocus !== null);
	}

	return {
		provider,
		ctx: windowCtx!,
		showInPlace(view) {
			update({ view });
			goHome();
		},
	};
}
