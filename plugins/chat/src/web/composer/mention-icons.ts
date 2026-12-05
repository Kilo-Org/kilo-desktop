import { createContext, useContext } from "react";

import type { IconComponent } from "../../contracts";
import { mentionType, type MentionSource } from "./mention-codec";

/** Chip icons by directive type, for the rich input's chips. */
export const MentionIconsContext = createContext<ReadonlyMap<string, IconComponent>>(new Map());

export function useMentionIcon(type: string): IconComponent | undefined {
	return useContext(MentionIconsContext).get(type);
}

export function mentionIcons(
	sources: readonly MentionSource[],
): ReadonlyMap<string, IconComponent> {
	return new Map(
		sources.flatMap((source) =>
			source.implementation.icon ? [[mentionType(source.key), source.implementation.icon]] : [],
		),
	);
}
