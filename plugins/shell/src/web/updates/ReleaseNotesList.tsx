import type { ReleaseNotes } from "@kilo-desktop/kernel";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	extractHighlightItems,
	formatReleaseDate,
	formatReleaseVersion,
	groupReleaseNoteItems,
} from "./formatReleaseNotes";

const MARKDOWN_NOTES_CLASS =
	"text-foreground/90 space-y-1.5 text-[13px] leading-[1.5] [&_h1]:text-[13px] [&_h2]:text-[13px] [&_h3]:text-[13px] [&_li]:my-0.5 [&_p]:my-1 [&_ul]:my-1 [&_ul]:pl-4";

/** Shown in place of a release's notes when every item was a dependency bump. */
const MAINTENANCE_NOTE = "Dependency and maintenance updates.";

interface ReleaseNotesListProps {
	notes: readonly ReleaseNotes[];
	/** Release whose version is already named by the surrounding heading. */
	targetVersion?: string | null | undefined;
	/** Combine all releases into one flat categorized list without per-build headers. */
	mergeReleases?: boolean;
}

interface NoteGroup {
	readonly label: string | null;
	readonly badgeClass: string;
	readonly dotClass: string;
	readonly items: readonly string[];
}

function ReleaseVersionLabel({
	version,
	publishedAt,
}: {
	readonly version: string;
	readonly publishedAt?: string | null;
}) {
	const parsed = formatReleaseVersion(version);
	const date = formatReleaseDate(publishedAt);
	if (parsed?.channel) {
		const secondary = date ?? parsed.channel;
		return (
			<div className="text-muted-foreground/75 text-2xs flex shrink-0 items-center gap-1">
				<code title={parsed.full} className="text-muted-foreground font-mono tabular-nums">
					{parsed.label}
				</code>
				<span aria-hidden="true">·</span>
				<span>{secondary}</span>
			</div>
		);
	}
	return (
		<code className="text-muted-foreground text-2xs inline-block shrink-0 font-mono tabular-nums">
			{version}
		</code>
	);
}

function GroupedItemsList({
	items,
	highlights,
}: {
	readonly items: readonly string[];
	readonly highlights?: ReadonlySet<string>;
}) {
	const grouped = groupReleaseNoteItems(items, highlights);
	const hasNamedCategories =
		grouped.highlights.length > 0 || grouped.features.length > 0 || grouped.fixes.length > 0;
	const groups: readonly NoteGroup[] = [
		{
			label: "Highlights",
			badgeClass: "bg-foreground/10 text-foreground",
			dotClass: "bg-foreground/60",
			items: grouped.highlights,
		},
		{
			label: "New",
			badgeClass: "bg-success-surface text-success-foreground",
			dotClass: "bg-success/70",
			items: grouped.features,
		},
		{
			label: "Fixed",
			badgeClass: "bg-info-surface text-info-foreground",
			dotClass: "bg-info/70",
			items: grouped.fixes,
		},
		{
			label: hasNamedCategories ? "Other" : null,
			badgeClass: "bg-muted text-muted-foreground",
			dotClass: "bg-muted-foreground/45",
			items: grouped.other,
		},
	].filter((group) => group.items.length > 0);

	if (groups.length === 0) {
		if (grouped.dependencyUpdates === 0) return null;
		return <p className="text-muted-foreground text-[13px] leading-[1.5]">{MAINTENANCE_NOTE}</p>;
	}

	return (
		<div className="space-y-3">
			{groups.map((group) => (
				<div key={group.label ?? "changes"} className="space-y-2">
					{group.label ? (
						<span
							className={cn(
								"inline-flex items-center rounded px-2 py-0.5 text-[11px] leading-tight font-semibold",
								group.badgeClass,
							)}
						>
							{group.label}
						</span>
					) : null}
					<ul className="space-y-2">
						{group.items.map((item, itemIndex) => (
							<li
								key={`${itemIndex}-${item}`}
								className="text-foreground/90 flex items-start gap-2 text-[13px] leading-[1.5]"
							>
								<span
									aria-hidden="true"
									className={cn("mt-[0.52rem] size-1.5 shrink-0 rounded-full", group.dotClass)}
								/>
								<span className="min-w-0 break-words">{item}</span>
							</li>
						))}
					</ul>
				</div>
			))}
		</div>
	);
}

/**
 * Renders the release notes for the pending update (newest first). Each
 * release shows its grouped user-facing items when present, omitting
 * dependency bumps (summarized in one line when they are all a release has),
 * or falls back to sanitized markdown prose.
 */
export function ReleaseNotesList({
	notes,
	targetVersion,
	mergeReleases = false,
}: ReleaseNotesListProps) {
	const visible = notes.filter(hasVisibleReleaseNotes);
	if (visible.length === 0) return null;

	if (mergeReleases) {
		const mergedItems = visible.flatMap((release) => release.items);
		const mergedHighlights = new Set<string>();
		for (const release of visible) {
			for (const item of extractHighlightItems(release.bodyMarkdown)) {
				mergedHighlights.add(item);
			}
		}
		const markdownEntries = visible
			.filter((release) => release.items.length === 0)
			.map((release) => ({
				version: release.version,
				body: renderableBodyMarkdown(release.bodyMarkdown),
			}))
			.filter((entry) => entry.body.length > 0);
		return (
			<div className="space-y-3">
				{mergedItems.length > 0 ? (
					<GroupedItemsList items={mergedItems} highlights={mergedHighlights} />
				) : null}
				{markdownEntries.map((entry) => (
					<MarkdownContent key={entry.version} text={entry.body} className={MARKDOWN_NOTES_CLASS} />
				))}
			</div>
		);
	}

	return (
		<div className="space-y-3">
			{visible.map((release, releaseIndex) => {
				const showVersionLabel = releaseIndex > 0 || release.version !== targetVersion;
				return (
					<section
						key={`${release.version}-${releaseIndex}`}
						className={cn("space-y-2", releaseIndex > 0 && "border-border-subtle border-t pt-3")}
					>
						{showVersionLabel ? (
							<ReleaseVersionLabel version={release.version} publishedAt={release.publishedAt} />
						) : null}
						{release.items.length > 0 ? (
							<GroupedItemsList
								items={release.items}
								highlights={extractHighlightItems(release.bodyMarkdown)}
							/>
						) : (
							<MarkdownContent
								text={renderableBodyMarkdown(release.bodyMarkdown)}
								className={MARKDOWN_NOTES_CLASS}
							/>
						)}
					</section>
				);
			})}
		</div>
	);
}

/** Whether a release has any user-visible notes to render. */
export function hasVisibleReleaseNotes(release: ReleaseNotes): boolean {
	if (release.items.length > 0) {
		const grouped = groupReleaseNoteItems(
			release.items,
			extractHighlightItems(release.bodyMarkdown),
		);
		return (
			grouped.highlights.length > 0 ||
			grouped.features.length > 0 ||
			grouped.fixes.length > 0 ||
			grouped.other.length > 0 ||
			grouped.dependencyUpdates > 0
		);
	}
	return renderableBodyMarkdown(release.bodyMarkdown).length > 0;
}

function renderableBodyMarkdown(markdown: string): string {
	return markdown
		.split("\n")
		.filter((line) => !/^\*\*full changelog\*\*:/i.test(line.trim()))
		.join("\n")
		.trim();
}
