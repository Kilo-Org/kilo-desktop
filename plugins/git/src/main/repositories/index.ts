import pLimit from "p-limit";

import {
	KernelWindows,
	type AnyDomainObject,
	type DomainObjectContext,
	type DomainObjectHandle,
	type DomainObjectMethodImpls,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import {
	FileWatcher,
	WorkSessions,
	Workspaces,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	Repositories,
	type GitRepositoryType,
	type GitStatus,
	type RepositoryEntry,
	type WorkingTree,
} from "../../contracts";
import {
	normalizePath,
	onRepositoryChanges,
	type RepositoryChanges,
} from "../../shared/repository-changes";
import {
	primaryFolderByWorkspace,
	workSessionPullRequestDirectory,
} from "../shared/pull-request-source";

/** Folders read at once; each read runs a few git processes. */
const CONCURRENT_READS = 4;
/** Folders followed only because someone asked for them by name; the oldest gives way. */
const MAX_REQUESTED = 50;

export interface RepositoryDetails {
	readonly originUrl: string | null;
	readonly defaultBranch: string | null;
}

/** Git reads: the repository area's git service, or a test's stand-in. */
export interface RepositorySource {
	type(directory: string): Promise<GitRepositoryType>;
	/** Null on a detached HEAD. */
	branch(directory: string): Promise<string | null>;
	details(directory: string): Promise<RepositoryDetails>;
	/** Null when `directory` is not in a repository. */
	status(directory: string): Promise<GitStatus | null>;
	/** Lines changed since the last commit. */
	lines(directory: string): Promise<{ additions: number; deletions: number }>;
}

/**
 * Git's own reads and actions: the repository area's git service runs them in
 * any authorized folder, and the clone area makes new ones.
 */
export type RepositoryActions = Pick<
	DomainObjectMethodImpls<typeof Repositories>,
	| "branches"
	| "worktrees"
	| "getDiffContents"
	| "clone"
	| "init"
	| "checkout"
	| "fetch"
	| "stageChanges"
	| "commit"
	| "push"
	| "pull"
>;

export interface RepositoriesArea {
	/** Something kilo.git did changed the repository in `directory`; ignored unless it is followed. */
	refresh(directory: string): void;
	/** A managed worktree's branch got a new name. */
	branchRenamed(directory: string, branch: string): void;
	/** A managed worktree whose folder was gone is back. */
	worktreeRestored(directory: string): void;
}

/**
 * What a read covers. `branch` is two small git processes, `details` (origin
 * and default branch) several but shared by a repository's worktrees and
 * rarely different, `workingTree` the expensive part.
 */
type Part = "branch" | "details" | "workingTree";
const BRANCH: readonly Part[] = ["branch"];
const WORKING_TREE: readonly Part[] = ["workingTree"];
const EVERYTHING: readonly Part[] = ["branch", "details", "workingTree"];

interface WindowReport {
	readonly directories: readonly string[];
	readonly visible: boolean;
}

function withoutRepository(kind: RepositoryEntry["kind"], observedAt: number): RepositoryEntry {
	return {
		kind,
		mainDirectory: null,
		rootDirectory: null,
		gitDirectory: null,
		branch: null,
		defaultBranch: null,
		originUrl: null,
		observedAt,
		workingTree: null,
	};
}

/** The main checkout: a worktree's git directory is `<main>/.git/worktrees/<name>`. */
function mainDirectoryOf(type: Extract<GitRepositoryType, { kind: "regular" }>): string {
	const main = /^(.+)[\\/]\.git(?:[\\/]worktrees[\\/][^\\/]+)?$/.exec(type.gitDir)?.[1];
	return main ?? type.topLevelWorkingDirectory;
}

interface Checkout {
	readonly mainDirectory: string;
	readonly rootDirectory: string;
	readonly gitDirectory: string;
}

/** Where a folder's checkout was last found; null when it wasn't. */
function checkoutOf(entry: RepositoryEntry | undefined): Checkout | null {
	if (!entry?.mainDirectory || !entry.rootDirectory || !entry.gitDirectory) return null;
	const { mainDirectory, rootDirectory, gitDirectory } = entry;
	return { mainDirectory, rootDirectory, gitDirectory };
}

function workingTreeOf(
	status: GitStatus,
	lines: WorkingTree["lines"],
	observedAt: number,
): WorkingTree {
	return {
		upstream: status.currentUpstreamBranch ?? null,
		ahead: status.branchAheadBehind?.ahead ?? 0,
		behind: status.branchAheadBehind?.behind ?? 0,
		filesChanged: status.workingDirectory.files.length,
		lines,
		observedAt,
	};
}

/** The checkouts whose HEAD (or whole `.git`) is among `gitPaths`, as their main directory. */
function checkoutsMoved(gitPaths: readonly string[]): ReadonlySet<string> {
	return new Set(
		gitPaths.flatMap((path) => /^(.*)\/\.git(?:\/(?:.*\/)?head)?$/i.exec(path)?.[1] ?? []),
	);
}

/**
 * The `kilo.git/repositories` domain object: which folders are followed, and
 * what is read about each when.
 *
 * - Followed: every workspace folder, every unarchived work session's folder,
 *   the folders windows show, and up to `MAX_REQUESTED` asked for with
 *   `refresh`. A folder no longer followed loses its entry.
 * - Shown (by a visible window): read in full on any `.git` change, and its
 *   working tree on an edit inside it. Any `.git` change counts, not only its
 *   own: a worktree's HEAD, refs and index live in the main repository's.
 * - In the background: only the branch, and only when a HEAD of its
 *   repository changes, so agents editing and committing there cost nothing.
 *   Becoming visible reads every branch again, for changes the file watcher
 *   missed.
 * - Reads are single-flight per folder: a change during one is remembered and
 *   read once when it settles, since git processes can't be taken back.
 * - Git's actions run in the repository area, which reports back through
 *   `refresh` when one changed something. `clone` runs in the clone area; its
 *   folder is followed once it is a workspace's.
 * - A failed read keeps what was known, and failing to read the working tree
 *   doesn't cost the branch (the last known one is kept until the branch is
 *   another); `unavailable` is only for a folder
 *   that was never read.
 */
export function activateRepositories(
	sdk: PluginSdk,
	{
		source,
		actions,
		now = Date.now,
	}: {
		readonly source: RepositorySource;
		readonly actions: RepositoryActions;
		readonly now?: () => number;
	},
): RepositoriesArea {
	let acted: (directory: string) => void = () => {};
	const provider = sdk.domainObjects.provide(Repositories, (ctx) => {
		const follower = createFollower(ctx, source, now);
		acted = follower.acted;
		return {
			initialState: { byDirectory: {} },
			methods: {
				setShown: ({ windowId, directories, visible }) =>
					follower.setShown(windowId, { directories, visible }),
				refresh: ({ directory }) => follower.refresh(directory),
				...actions,
			},
			start: follower.start,
		};
	});
	return {
		refresh: (directory) => acted(directory),
		branchRenamed: (directory, branch) =>
			provider.emit("worktree-branch-renamed", { directory, branch }),
		worktreeRestored: (directory) => provider.emit("worktree-restored", { directory }),
	};
}

function createFollower(
	ctx: DomainObjectContext<typeof Repositories>,
	source: RepositorySource,
	now: () => number,
) {
	const limit = pLimit(CONCURRENT_READS);
	const reports = new Map<string, WindowReport>();
	const requested = new Set<string>();
	/** Folders being read, with what to read again once that settles. */
	const reading = new Map<string, Set<Part>>();
	/** By main directory. */
	const knownDetails = new Map<string, Promise<RepositoryDetails>>();
	let followed: ReadonlySet<string> = new Set();
	let started = false;
	let disposed = false;
	ctx.onDispose(() => {
		disposed = true;
	});

	const entryOf = (directory: string): RepositoryEntry | undefined =>
		ctx.state.byDirectory[directory];
	const isVisible = () => [...reports.values()].some(({ visible }) => visible);
	const shown = () =>
		new Set([...reports.values()].flatMap((report) => (report.visible ? report.directories : [])));

	function publish(directory: string, entry: RepositoryEntry): void {
		if (disposed || !followed.has(directory)) return;
		const previous = entryOf(directory);
		ctx.setState({ byDirectory: { ...ctx.state.byDirectory, [directory]: entry } });
		if (
			previous?.kind === "regular" &&
			entry.kind === "regular" &&
			previous.branch !== entry.branch
		) {
			ctx.emit("branch-changed", { directory, branch: entry.branch, previous: previous.branch });
		}
	}

	function read(directory: string, parts: readonly Part[]): void {
		const again = reading.get(directory);
		if (again) {
			for (const part of parts) again.add(part);
			return;
		}
		reading.set(directory, new Set());
		void limit(() => load(directory, new Set(parts)))
			.catch((error: unknown) => {
				ctx.logger.debug("Could not read a repository", directory, error);
				if (!entryOf(directory)) publish(directory, withoutRepository("unavailable", now()));
			})
			.finally(() => {
				const missed = reading.get(directory) ?? new Set<Part>();
				reading.delete(directory);
				if (missed.size > 0) read(directory, [...missed]);
			});
	}
	const readFully = (directory: string) =>
		read(directory, shown().has(directory) ? EVERYTHING : BRANCH);

	/** Origin and default branch; what is known of the repository unless `fresh`. */
	async function details(main: string, directory: string, fresh: boolean) {
		const known = knownDetails.get(main);
		if (known && !fresh) return known;
		const answer = source.details(directory).catch(async () => {
			const last = await known;
			if (!last) knownDetails.delete(main);
			return last ?? { originUrl: null, defaultBranch: null };
		});
		knownDetails.set(main, answer);
		return answer;
	}

	async function load(directory: string, parts: ReadonlySet<Part>): Promise<void> {
		if (disposed || !followed.has(directory)) return;
		let checkout = checkoutOf(entryOf(directory));
		if (parts.has("branch") || !entryOf(directory)) {
			const type = await source.type(directory);
			if (type.kind !== "regular") {
				if (entryOf(directory)?.kind !== type.kind) {
					publish(directory, withoutRepository(type.kind, now()));
				}
				return;
			}
			checkout = {
				mainDirectory: mainDirectoryOf(type),
				rootDirectory: type.topLevelWorkingDirectory,
				gitDirectory: type.gitDir,
			};
		}
		if (!checkout) return;

		const lines =
			parts.has("workingTree") && shown().has(directory)
				? source.lines(directory).catch(() => null)
				: null;
		const status = lines
			? await source.status(directory).catch((error: unknown) => {
					ctx.logger.debug("Could not read a repository's changes", directory, error);
					return null;
				})
			: null;
		const [branch, { originUrl, defaultBranch }] = await Promise.all([
			status ? (status.currentBranch ?? null) : source.branch(directory),
			details(checkout.mainDirectory, directory, parts.has("details")),
		]);
		const observedAt = now();
		const known = entryOf(directory);
		// What was ahead, behind and changed says nothing about another branch.
		const last = known?.branch === branch ? known.workingTree : null;
		const entry: RepositoryEntry = {
			kind: "regular",
			...checkout,
			branch,
			defaultBranch: defaultBranch?.replace(/^origin\//, "") ?? null,
			originUrl,
			observedAt,
			workingTree: status ? workingTreeOf(status, last?.lines ?? null, observedAt) : last,
		};
		publish(directory, entry);
		// Counting lines can take longer than the rest, which needn't wait for it.
		const counted = await lines;
		if (!counted || !entry.workingTree) return;
		publish(directory, { ...entry, workingTree: { ...entry.workingTree, lines: counted } });
	}

	let workspaces: DomainObjectHandle<typeof Workspaces> | null = null;
	let workSessions: DomainObjectHandle<typeof WorkSessions> | null = null;

	function openFolders(): string[] {
		const all = workspaces?.getState().workspaces ?? [];
		const primaryFolders = primaryFolderByWorkspace(all);
		const sessions = workSessions?.getState().workSessions ?? [];
		return [
			...all.flatMap(({ folders }) => folders.map(({ path }) => path)),
			...sessions.flatMap((session) => {
				if (session.archived) return [];
				return workSessionPullRequestDirectory(session, all, primaryFolders) ?? [];
			}),
		];
	}

	/** Brings `followed` and the entries in line with what is open; returns the folders it started to read. */
	function follow(): ReadonlySet<string> {
		const next = new Set([...openFolders(), ...shown(), ...requested]);
		const added = new Set([...next].filter((directory) => !followed.has(directory)));
		followed = next;
		const entries = Object.entries(ctx.state.byDirectory);
		const kept = entries.filter(([directory]) => next.has(directory));
		if (kept.length < entries.length) {
			ctx.setState({ byDirectory: Object.fromEntries(kept) });
			const mains = new Set(kept.map(([, { mainDirectory }]) => mainDirectory));
			for (const main of knownDetails.keys()) if (!mains.has(main)) knownDetails.delete(main);
		}
		if (!started) return new Set();
		for (const directory of added) readFully(directory);
		return added;
	}

	function setShown(windowId: string, report: WindowReport): void {
		const before = shown();
		const wasVisible = isVisible();
		reports.set(windowId, report);
		const visible = isVisible();
		const starting = visible && !started;
		started ||= visible;
		const added = follow();
		if (!visible) return;
		const nowShown = shown();
		for (const directory of followed) {
			if (added.has(directory)) continue;
			const appeared = nowShown.has(directory) && !before.has(directory);
			if (starting || !wasVisible || appeared) readFully(directory);
		}
	}

	function refresh(directory: string): void {
		if (!followed.has(directory)) {
			requested.add(directory);
			if (requested.size > MAX_REQUESTED) requested.delete([...requested][0]!);
			if (follow().has(directory)) return;
		}
		read(directory, EVERYTHING);
	}

	function filesChanged({ gitPaths, otherPaths }: RepositoryChanges): void {
		if (!started) return;
		const onScreen = shown();
		if (gitPaths.length > 0) for (const directory of onScreen) read(directory, EVERYTHING);
		else {
			for (const directory of onScreen) {
				const folder = `${normalizePath(directory)}/`;
				if (otherPaths.some((path) => path.startsWith(folder))) read(directory, WORKING_TREE);
			}
		}

		const moved = checkoutsMoved(gitPaths);
		if (moved.size === 0) return;
		const mainOf = (directory: string) =>
			normalizePath(entryOf(directory)?.mainDirectory ?? directory);
		// A folder reached through a link has another path than git reports, so match by either.
		const mains = new Set(
			[...followed]
				.filter((directory) => moved.has(normalizePath(directory)) || moved.has(mainOf(directory)))
				.map(mainOf),
		);
		for (const directory of followed) {
			if (onScreen.has(directory)) continue;
			// Not read yet, not readable then, or a removed worktree coming back: this could be its HEAD.
			const kind = entryOf(directory)?.kind ?? "unavailable";
			const unplaced = kind === "unavailable" || kind === "missing";
			if (unplaced || mains.has(mainOf(directory))) read(directory, BRANCH);
		}
	}

	/** Runs `use` with the domain object while it is there; `use` returns its cleanup. */
	function whilePresent<TDomain extends AnyDomainObject>(
		domainObject: TDomain,
		use: (handle: DomainObjectHandle<TDomain>) => () => void,
	): void {
		let stop: (() => void) | undefined;
		ctx.onDispose(() => stop?.());
		ctx.domainObjects.track(domainObject, {
			added: (handle) => {
				stop = use(handle);
			},
			removed: () => {
				stop?.();
				stop = undefined;
			},
		});
	}

	function start(): void {
		whilePresent(Workspaces, (handle) => {
			workspaces = handle;
			follow();
			const stop = handle.subscribe(() => void follow());
			return () => {
				stop();
				workspaces = null;
			};
		});
		whilePresent(WorkSessions, (handle) => {
			workSessions = handle;
			follow();
			const stop = handle.subscribe(() => void follow());
			return () => {
				stop();
				workSessions = null;
			};
		});
		whilePresent(FileWatcher, (files) => onRepositoryChanges(files, filesChanged));
		whilePresent(KernelWindows, (windows) =>
			windows.subscribe(({ windows: open }) => {
				const closed = [...reports.keys()].filter((windowId) => !open[windowId]);
				for (const windowId of closed) reports.delete(windowId);
				if (closed.length > 0) follow();
			}),
		);
	}

	return {
		start,
		setShown,
		refresh,
		acted: (directory: string) => {
			if (followed.has(directory)) read(directory, EVERYTHING);
		},
	};
}
