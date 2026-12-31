import { useState } from "react";

import type { Section, Sections } from "./items";

/** Counts the times items changed section, and names the ones that did so last. */
export interface Moves {
	readonly count: number;
	readonly ids: ReadonlySet<string>;
}

type Standing = ReadonlyMap<string, Section>;

function standingOf(sections: Sections | null): Standing {
	if (!sections) return new Map();
	return new Map(
		(Object.keys(sections) as Section[]).flatMap((section) =>
			sections[section].map(({ id }) => [id, section] as const),
		),
	);
}

const isSame = (a: Standing, b: Standing) =>
	a.size === b.size && Array.from(a).every(([id, section]) => b.get(id) === section);

/** Follows items from section to section. Items that come, go or change order don't count. */
export function useMoves(sections: Sections | null): Moves {
	const standing = standingOf(sections);
	const [last, setLast] = useState<Moves & { readonly standing: Standing }>(() => ({
		standing,
		count: 0,
		ids: new Set(),
	}));
	if (isSame(standing, last.standing)) return last;
	const moved = Array.from(standing.keys()).filter(
		(id) => last.standing.has(id) && last.standing.get(id) !== standing.get(id),
	);
	const next = moved.length
		? { standing, count: last.count + 1, ids: new Set(moved) }
		: { ...last, standing };
	setLast(next);
	return next;
}

/** On-screen movement, so it eases both in and out. */
export const MOVE_TRANSITION = { duration: 0.3, ease: [0.77, 0, 0.175, 1] } as const;

/**
 * Motion props for whatever a move displaces. Only a move animates it: adding, expanding and
 * re-sorting change the layout too, and stay instant.
 */
export const slideOnMove = ({ count }: Moves) =>
	({ layout: "position", layoutDependency: count }) as const;
