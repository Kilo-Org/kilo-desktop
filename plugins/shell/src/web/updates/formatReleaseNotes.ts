const PREVIEW_VERSION = /^(\d+\.\d+\.\d+)-preview-\d{6}-\d{5}$/;
const CONVENTIONAL_PREFIX = /^([a-z]+)(?:\(([^)]*)\))?!?:\s*(.+)$/i;
const DEPENDENCY_SCOPES = new Set(["deps", "deps-dev"]);
const INTERNAL_SCOPES = new Set(["ci", "codeowners", "e2e", "release", "test", "tests"]);

const BUMP_FROM_TO = /^bump\s+\S+\s+from\s+\S+\s+to\s+\S+(?:\s+in\s+the\s+.+\s+group)?$/i;
const BUMP_GROUP =
	/^bump\s+the\s+.+?\s+group\s+across\s+\d+\s+director(?:y|ies)\s+with\s+\d+\s+updates?$/i;

export interface FormattedReleaseVersion {
	readonly label: string;
	readonly channel: string | null;
	readonly full: string;
}

export interface GroupedReleaseItems {
	readonly highlights: readonly string[];
	readonly features: readonly string[];
	readonly fixes: readonly string[];
	readonly other: readonly string[];
	/** Dependency bumps dropped from the groups above. */
	readonly dependencyUpdates: number;
}

/** Splits a build version like `1.0.2-preview-261209-03081` into displayable parts. */
export function formatReleaseVersion(
	version: string | null | undefined,
): FormattedReleaseVersion | null {
	const trimmed = version?.trim();
	if (!trimmed) return null;
	const preview = PREVIEW_VERSION.exec(trimmed);
	if (preview?.[1]) {
		return { label: `v${preview[1]}`, channel: "Preview", full: trimmed };
	}
	return {
		label: trimmed.startsWith("v") ? trimmed : `v${trimmed}`,
		channel: null,
		full: trimmed,
	};
}

function capitalizeSentence(text: string): string {
	// Keep camelCase identifiers such as "macOS" or "iOS" untouched.
	if (/^[a-z]/.test(text) && !/^[a-z]+[A-Z]/.test(text)) {
		return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
	}
	return text;
}

/** Extracts bullet lines from a leading `## Highlights` section, if present. */
export function extractHighlightItems(bodyMarkdown: string): Set<string> {
	const highlights = new Set<string>();
	let inHighlights = false;
	for (const rawLine of bodyMarkdown.split("\n")) {
		const line = rawLine.trim();
		if (/^##\s+highlights\s*$/i.test(line)) {
			inHighlights = true;
			continue;
		}
		if (inHighlights && /^#{1,6}\s+/.test(line)) break;
		if (!inHighlights) continue;
		const bullet = /^[-*]\s+(.+)$/.exec(line);
		if (bullet?.[1]) highlights.add(bullet[1].trim());
	}
	return highlights;
}

/**
 * Classifies release-note items into user-facing groups and drops dependency
 * bump noise (`chore(deps): …`, `chore(deps-dev): …`), counting what it drops
 * so a dependency-only release can still say it has changes.
 */
export function groupReleaseNoteItems(
	items: readonly string[],
	highlightSet?: ReadonlySet<string>,
): GroupedReleaseItems {
	const highlights: string[] = [];
	const features: string[] = [];
	const fixes: string[] = [];
	const other: string[] = [];
	let dependencyUpdates = 0;

	for (const rawItem of items) {
		const item = rawItem.trim();
		if (!item) continue;
		if (highlightSet?.has(item)) {
			highlights.push(item);
			continue;
		}
		const match = CONVENTIONAL_PREFIX.exec(item);
		if (!match) {
			other.push(item);
			continue;
		}
		const type = match[1]!.toLowerCase();
		const scope = match[2]?.trim().toLowerCase() ?? "";
		const description = match[3]!.trim();

		if (
			DEPENDENCY_SCOPES.has(scope) ||
			((type === "chore" || type === "build") &&
				(BUMP_FROM_TO.test(description) || BUMP_GROUP.test(description)))
		) {
			dependencyUpdates++;
			continue;
		}

		const formatted = capitalizeSentence(description);
		if (INTERNAL_SCOPES.has(scope)) {
			other.push(formatted);
		} else if (type === "feat") {
			features.push(formatted);
		} else if (type === "fix" || type === "perf") {
			fixes.push(formatted);
		} else {
			other.push(formatted);
		}
	}

	return { highlights, features, fixes, other, dependencyUpdates };
}

const RELEASE_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
	month: "short",
	day: "numeric",
	timeZone: "UTC",
});

/** Formats an ISO release timestamp as a compact UTC date such as "Dec 9". */
export function formatReleaseDate(iso: string | null | undefined): string | null {
	if (!iso) return null;
	const parsed = new Date(iso);
	if (Number.isNaN(parsed.getTime())) return null;
	return RELEASE_DATE_FORMATTER.format(parsed);
}
