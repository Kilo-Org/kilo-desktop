import { describe, expect, it } from "vitest";

import {
	extractHighlightItems,
	formatReleaseDate,
	formatReleaseVersion,
	groupReleaseNoteItems,
} from "./formatReleaseNotes";

describe("formatReleaseVersion", () => {
	it("splits preview build versions into a short version and Preview channel", () => {
		expect(formatReleaseVersion("1.0.2-preview-261209-03081")).toEqual({
			label: "v1.0.2",
			channel: "Preview",
			full: "1.0.2-preview-261209-03081",
		});
	});

	it("formats stable and non-preview prerelease versions", () => {
		expect(formatReleaseVersion("1.2.3")).toEqual({
			label: "v1.2.3",
			channel: null,
			full: "1.2.3",
		});
		expect(formatReleaseVersion("1.2.3-alpha.1")).toEqual({
			label: "v1.2.3-alpha.1",
			channel: null,
			full: "1.2.3-alpha.1",
		});
	});

	it("returns null when the version is missing or blank", () => {
		expect(formatReleaseVersion(null)).toBeNull();
		expect(formatReleaseVersion(undefined)).toBeNull();
		expect(formatReleaseVersion("   ")).toBeNull();
	});
});

describe("groupReleaseNoteItems", () => {
	it("groups features, fixes, and other items while omitting dependency updates", () => {
		const grouped = groupReleaseNoteItems([
			"feat(shell): reveal the app log",
			"fix(files): reopen the file pane",
			"perf(git): speed up status checks",
			"chore(codeowners): give QA ownership of e2e",
			"feat(ci): cache test runner",
			"Faster startup",
			"fix(mac): keep macOS titlebar aligned",
			"chore(deps-dev): bump oxfmt from 0.81.0 to 0.82.0 in the oxfmt group",
			"chore(deps): bump phoria2 from 1.13.0 to 1.14.1",
			"chore(deps-dev): bump the oxlint group across 1 directory with 2 updates",
			"chore(deps): update pnpm to v12.10.1",
		]);

		expect(grouped).toEqual({
			highlights: [],
			features: ["Reveal the app log"],
			fixes: ["Reopen the file pane", "Speed up status checks", "Keep macOS titlebar aligned"],
			other: ["Give QA ownership of e2e", "Cache test runner", "Faster startup"],
			dependencyUpdates: 4,
		});
	});

	it("counts dependency bumps when they are the only items", () => {
		const grouped = groupReleaseNoteItems([
			"chore(deps): bump typescript from 7.0.2 to 7.1.2",
			"chore(deps): bump the modelcontextprotocol group across 1 directory with 2 updates",
		]);

		expect(grouped).toEqual({
			highlights: [],
			features: [],
			fixes: [],
			other: [],
			dependencyUpdates: 2,
		});
	});

	it("keeps ## Highlights bullets first and drops dependency bumps", () => {
		const highlights = extractHighlightItems(
			"## Highlights\n\n- Workspaces now sync across devices.\n\n## What's Changed\n* feat(shell): reveal the app log",
		);
		const grouped = groupReleaseNoteItems(
			[
				"Workspaces now sync across devices.",
				"feat(shell): reveal the app log",
				"chore(deps-dev): bump the oxlint group across 1 directory with 2 updates",
			],
			highlights,
		);

		expect(grouped).toEqual({
			highlights: ["Workspaces now sync across devices."],
			features: ["Reveal the app log"],
			fixes: [],
			other: [],
			dependencyUpdates: 1,
		});
	});

	it("preserves camelCase leading names and acronyms after stripping prefixes", () => {
		const grouped = groupReleaseNoteItems([
			"fix(shell): macOS vibrancy stays active",
			"feat(core): UTF-8 filename handling",
		]);

		expect(grouped.fixes).toEqual(["macOS vibrancy stays active"]);
		expect(grouped.features).toEqual(["UTF-8 filename handling"]);
	});
});

describe("formatReleaseDate", () => {
	it("formats valid ISO timestamps and ignores invalid ones", () => {
		expect(formatReleaseDate("2026-12-09T12:00:00Z")).toBe("Dec 9");
		expect(formatReleaseDate("not-a-date")).toBeNull();
		expect(formatReleaseDate(null)).toBeNull();
	});
});
