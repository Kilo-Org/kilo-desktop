import { KernelUpdater, type UpdaterState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";

export interface UpdateActionResult {
	readonly accepted: boolean;
	readonly state: UpdaterState;
}

export interface Updates {
	/** Null while the updater's state is unknown. */
	readonly state: UpdaterState | null;
	check(): Promise<UpdateActionResult>;
	setTrack(track: string): Promise<UpdateActionResult>;
	install(): Promise<UpdateActionResult>;
}

const PREVIEW_MODE = import.meta.env.DEV ? import.meta.env.VITE_UPDATE_PREVIEW : undefined;
const PREVIEW_STATE: UpdaterState | null =
	PREVIEW_MODE === "downloaded" || PREVIEW_MODE === "available"
		? {
				enabled: true,
				status: PREVIEW_MODE,
				track: "preview",
				installedTrack: "preview",
				currentVersion: "1.0.1",
				availableVersion: "1.0.2-preview-261209-03081",
				downloadedVersion: PREVIEW_MODE === "downloaded" ? "1.0.2-preview-261209-03081" : null,
				downloadUrl:
					PREVIEW_MODE === "available"
						? "https://example.com/kilo-desktop/preview/linux/x64/kilo-desktop.deb"
						: null,
				checkedAt: new Date().toISOString(),
				message: null,
				releaseNotes: [
					{
						version: "1.0.2-preview-261209-03081",
						previousVersion: "1.0.2-preview-261208-19420",
						title: "Kilo Desktop Preview",
						publishedAt: new Date().toISOString(),
						bodyMarkdown: "",
						items: [
							"feat(shell): add expandable sidebar update card with grouped release notes",
							"feat(chat): support pasting screenshots directly into the composer",
							"feat(files): open diff view from modified entries in the file tree",
							"fix(terminal): keep scrollback position when switching work sessions",
							"fix(git): refresh staged status after discarding hunks",
							"fix(shell): restore window bounds across multi-display wake",
							"perf(work-sessions): reduce sidebar re-renders during streaming",
							"chore(deps-dev): bump oxfmt from 0.81.0 to 0.82.0 in the oxfmt group",
							"chore(deps): bump phoria2 from 1.13.0 to 1.14.1",
							"chore(deps): bump @fontsource-variable/manrope from 5.3.0 to 5.3.2",
							"chore(deps): bump systeminformation from 5.33.31 to 5.33.32",
							"chore(deps-dev): bump tar from 8.1.4 to 8.1.5",
							"chore(deps-dev): bump lint-staged from 17.6.3 to 17.7.0",
							"chore(deps): bump koffi from 3.4.0 to 3.4.1",
							"chore(deps-dev): bump the oxlint group across 1 directory with 2 updates",
						],
					},
					{
						version: "1.0.2-preview-261208-19420",
						previousVersion: "1.0.1",
						title: "Kilo Desktop Preview",
						publishedAt: new Date(Date.now() - 86_400_000).toISOString(),
						bodyMarkdown: "",
						items: [
							"feat(notebooks): show kernel restart status in the toolbar",
							"fix(environments): surface conda policy block details inline",
							"fix(shell): focus settings search field on desktop open",
							"chore(deps-dev): bump oxc-parser from 0.161.0 to 0.162.0",
						],
					},
				],
			}
		: null;

const PREVIEW_UPDATES: Updates | null = PREVIEW_STATE
	? {
			state: PREVIEW_STATE,
			check: async () => ({ accepted: false, state: PREVIEW_STATE }),
			setTrack: async () => ({ accepted: false, state: PREVIEW_STATE }),
			install: async () => ({ accepted: false, state: PREVIEW_STATE }),
		}
	: null;

const selectState = (state: UpdaterState) => state;

/**
 * The desktop updater (`kernel/updater`); null where there is no updater
 * (browser mode). `VITE_UPDATE_PREVIEW=downloaded` fakes a ready update and
 * `VITE_UPDATE_PREVIEW=available` a download-only (Linux) one in development.
 */
export function useUpdates(): Updates | null {
	const updater = useDomainObject(KernelUpdater);
	const state = useDomainObjectState(KernelUpdater, selectState);
	if (PREVIEW_UPDATES) return PREVIEW_UPDATES;
	if (!updater) return null;
	return {
		state: state ?? null,
		check: () => updater.methods.check(undefined),
		setTrack: (track) => updater.methods.setTrack({ track }),
		install: () => updater.methods.install(undefined),
	};
}
