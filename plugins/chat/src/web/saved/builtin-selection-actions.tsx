import { BookmarkMinusIcon, BookmarkPlusIcon, CopyIcon } from "lucide-react";
import type { FC } from "react";

import type { SelectionActionImplementation, SelectionActionStateProps } from "../../contracts";
import { useSavedLayer } from "./saved-layer";

const SaveButton: FC<SelectionActionStateProps> = ({ context, children }) => {
	const layer = useSavedLayer();
	if (context.mode !== "save") return children({ hidden: true });
	return children({
		icon: BookmarkPlusIcon,
		label: "Save",
		keepOpen: true,
		run: async () => {
			await layer?.saveSelection(context);
		},
	});
};

const RemoveButton: FC<SelectionActionStateProps> = ({ context, children }) => {
	const layer = useSavedLayer();
	if (context.mode !== "remove") return children({ hidden: true });
	return children({
		icon: BookmarkMinusIcon,
		label: "Remove",
		run: async () => {
			await layer?.removeSelection(context);
		},
	});
};

const CopyButton: FC<SelectionActionStateProps> = ({ context, children }) => {
	const layer = useSavedLayer();
	return children({
		icon: CopyIcon,
		iconOnly: true,
		ariaLabel: "Copy",
		dividerBefore: true,
		run: async () => {
			await layer?.copySelection(context);
		},
	});
};

/**
 * kilo.chat's own `kilo.chat/selection-action` contributions: Save (swapped
 * for Remove once saved) and Copy, with the divider before Copy.
 */
export const BUILTIN_SELECTION_ACTIONS: Readonly<Record<string, SelectionActionImplementation>> = {
	save: { Button: SaveButton },
	remove: { Button: RemoveButton },
	copy: { Button: CopyButton },
};
