import { Columns2Icon, GalleryHorizontalIcon, LayoutGridIcon } from "lucide-react";
import { describe, expect, it } from "vitest";

import {
	resolveActivePaneArrangement,
	resolvePaneArrangements,
	type PaneArrangementContribution,
} from "./pane-arrangements";

const contribution = (
	key: string,
	overrides: {
		title?: string;
		order?: number;
		isDefault?: boolean;
		arrangementId?: string;
		implemented?: boolean;
	} = {},
): PaneArrangementContribution => ({
	key,
	metadata: {
		title: overrides.title ?? key,
		order: overrides.order ?? 100,
		isDefault: overrides.isDefault ?? false,
		...(overrides.arrangementId ? { arrangementId: overrides.arrangementId } : {}),
	},
	...(overrides.implemented === false ? {} : { implementation: { icon: LayoutGridIcon } }),
});

describe("pane-arrangements", () => {
	it("orders implemented contributions by metadata.order and deduplicates by persisted id", () => {
		const entries: PaneArrangementContribution[] = [
			contribution("plugin.late/custom", { title: "Late", order: 30, arrangementId: "tiles" }),
			contribution("plugin.unimplemented/missing", {
				title: "Missing",
				order: 0,
				implemented: false,
			}),
			contribution("kilo.work-sessions/carousel", {
				title: "Carousel",
				order: 10,
				arrangementId: "carousel",
			}),
			contribution("kilo.work-sessions/tiles", {
				title: "Tiles",
				order: 0,
				isDefault: true,
				arrangementId: "tiles",
			}),
		];

		const resolved = resolvePaneArrangements(entries);
		expect(resolved.map((entry) => ({ id: entry.id, title: entry.title }))).toEqual([
			{ id: "tiles", title: "Tiles" },
			{ id: "carousel", title: "Carousel" },
		]);
	});

	it("matches the saved arrangement when contributed", () => {
		const entries: PaneArrangementContribution[] = [
			{
				key: "kilo.work-sessions/tiles",
				metadata: { title: "Tiles", order: 0, isDefault: true, arrangementId: "tiles" },
				implementation: { icon: Columns2Icon },
			},
			{
				key: "kilo.work-sessions/carousel",
				metadata: { title: "Carousel", order: 10, isDefault: false, arrangementId: "carousel" },
				implementation: { icon: GalleryHorizontalIcon },
			},
		];

		const resolved = resolveActivePaneArrangement(entries, "carousel");
		expect(resolved.effectiveId).toBe("carousel");
		expect(resolved.active?.title).toBe("Carousel");
	});

	it("falls back to the first isDefault contribution when the saved arrangement is unavailable", () => {
		const entries: PaneArrangementContribution[] = [
			contribution("plugin.a/first", { title: "First", order: 0 }),
			contribution("plugin.b/default", { title: "Default Mode", order: 10, isDefault: true }),
			contribution("plugin.c/other-default", {
				title: "Later Default",
				order: 20,
				isDefault: true,
			}),
		];

		const resolved = resolveActivePaneArrangement(entries, "gone.plugin/missing");
		expect(resolved.effectiveId).toBe("plugin.b/default");
		expect(resolved.active?.title).toBe("Default Mode");
	});

	it("falls back to the first ordered contribution when none is marked isDefault", () => {
		const entries: PaneArrangementContribution[] = [
			contribution("plugin.b/second", { title: "Second", order: 20 }),
			contribution("plugin.a/first", { title: "First", order: 5 }),
		];

		const resolved = resolveActivePaneArrangement(entries, "gone.plugin/missing");
		expect(resolved.effectiveId).toBe("plugin.a/first");
		expect(resolved.active?.title).toBe("First");
	});

	it("falls back to built-in tiles when no arrangement is contributed", () => {
		const resolved = resolveActivePaneArrangement([], "gone.plugin/missing");
		expect(resolved.options).toEqual([]);
		expect(resolved.active).toBeUndefined();
		expect(resolved.effectiveId).toBe("tiles");
	});
});
