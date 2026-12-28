import {
	KernelError,
	type DomainObjectAccess,
	type EntityRef,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import {
	FileEntity,
	Panes,
	UrlEntity,
	Workspaces,
	type NewSessionPane,
} from "../../contracts/model";
import { openerFor } from "../../contracts/model/openers";
import { PaneKind } from "../../contracts/ui/pane-kind";
import { fileInFolder } from "../workspaces/file-in-folder";

type NewSessionPanesSdk = Pick<PluginSdk, "extensions" | "context"> & {
	readonly domainObjects: DomainObjectAccess;
};

type ReadyPane = { readonly kind: string } | { readonly ref: EntityRef };
type CheckedPane = ReadyPane | { readonly folder: string | undefined; readonly path: string };

function checkKind(sdk: NewSessionPanesSdk, requested: string): ReadyPane {
	const kinds = sdk.extensions.list(PaneKind);
	const kind = kinds.find(({ key }) => key === requested);
	if (!kind) {
		const available = kinds
			.filter(({ metadata }) => metadata.launch.newSession)
			.map(({ key }) => key);
		throw new KernelError(
			"VALIDATION",
			`There is no "${requested}" tab. Available: ${available.join(", ")}.`,
		);
	}
	const { title, launch, availableWhen, unavailableHint } = kind.metadata;
	if (!launch.newSession) {
		throw new KernelError("VALIDATION", `A new session can't start with a ${title} tab.`);
	}
	if (availableWhen && !sdk.context.evaluate(availableWhen)) {
		throw new KernelError(
			"UNAVAILABLE",
			unavailableHint ?? `The ${title} tab is unavailable right now.`,
		);
	}
	return { kind: kind.key };
}

function checkUrl(sdk: NewSessionPanesSdk, requested: string): ReadyPane {
	const url = URL.canParse(requested) ? new URL(requested) : undefined;
	if (url?.protocol !== "http:" && url?.protocol !== "https:") {
		throw new KernelError("VALIDATION", `"${requested}" is not a full HTTP or HTTPS URL.`);
	}
	const ref: EntityRef = { type: UrlEntity.id, id: url.href };
	if (!openerFor(sdk, ref)) throw new KernelError("UNAVAILABLE", "No tab opens web pages.");
	return { ref };
}

/**
 * The panes `WorkSessions.create` opens, in the steps it takes them through so
 * that what can be refused is refused as early as possible: checked before
 * anything is made, files placed once the work session's folder is known
 * (a worktree has only its branch's files) but before it exists, then opened.
 */
export class NewSessionPanes {
	readonly #sdk: NewSessionPanesSdk;
	readonly #primary: string | undefined;
	readonly #checked: readonly CheckedPane[];

	/** Throws when a pane can't be opened wherever the work session is placed. */
	constructor(
		sdk: NewSessionPanesSdk,
		workspaceId: string | null,
		panes: readonly NewSessionPane[],
	) {
		this.#sdk = sdk;
		const folders =
			sdk.domainObjects
				.get(Workspaces)
				?.getState()
				.workspaces.find(({ id }) => id === workspaceId)?.folders ?? [];
		this.#primary = folders.find(({ isPrimary }) => isPrimary)?.path;
		if (panes.length > 0) this.#panes();
		this.#checked = panes.map((pane) => {
			if ("kind" in pane) return checkKind(sdk, pane.kind);
			if ("url" in pane) return checkUrl(sdk, pane.url);
			const { folder, path } = pane.file;
			if (folder && workspaceId && !folders.some((candidate) => candidate.path === folder)) {
				throw new KernelError("VALIDATION", `"${folder}" isn't a folder of the workspace.`);
			}
			if (!openerFor(sdk, { type: FileEntity.id, id: path })) {
				throw new KernelError("UNAVAILABLE", "No tab opens files.");
			}
			return { folder: folder === this.#primary ? undefined : folder, path };
		});
	}

	/** Finds each file where the work session works: `copy`, else the workspace's own folder. */
	place(copy: string | undefined): Promise<ReadyPane[]> {
		return Promise.all(
			this.#checked.map(async (pane) => {
				if (!("path" in pane)) return pane;
				const folder = pane.folder ?? copy ?? this.#primary;
				if (!folder) throw new KernelError("VALIDATION", "A file needs a workspace folder.");
				const file = await fileInFolder(this.#sdk.domainObjects, folder, pane.path);
				if (!file) {
					throw new KernelError(
						"NOT_FOUND",
						`"${pane.path}" is not in the new session's folder. A new worktree has only committed files of its base branch.`,
					);
				}
				return { ref: { type: FileEntity.id, id: file } };
			}),
		);
	}

	async open(workSessionId: string, ready: readonly ReadyPane[]): Promise<void> {
		for (const [index, pane] of ready.entries()) {
			const target = { workSessionId, activate: index === 0 };
			const { open, openObject } = this.#panes().methods;
			// In order: tabs show in the order they open.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const opened = await ("kind" in pane
				? open({ ...target, kind: pane.kind })
				: openObject({ ...target, ref: pane.ref }));
			if (!opened) throw new KernelError("UNAVAILABLE", "A tab for the session couldn't open.");
		}
	}

	#panes() {
		const panes = this.#sdk.domainObjects.get(Panes);
		if (!panes) throw new KernelError("UNAVAILABLE", "Sessions are unavailable right now.");
		return panes;
	}
}
