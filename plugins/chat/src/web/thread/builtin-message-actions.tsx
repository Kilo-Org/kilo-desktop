import { useActionBarCopy } from "@assistant-ui/core/react";
import { useAui, useAuiState } from "@assistant-ui/react";
import { CheckIcon, CopyIcon, DownloadIcon } from "lucide-react";
import type { FC } from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

import type {
	IconComponent,
	MessageActionImplementation,
	MessageActionStateProps,
} from "../../contracts";
import { ReadReplyButton } from "../reading/reply-focus";
import { BookmarkButton } from "../saved/BookmarkButton";
import { useShellCopyText } from "./use-shell-copy-text";

const CopiedIcon: IconComponent = ({ className }) => (
	<CheckIcon className={cn("animate-in zoom-in-50 fade-in duration-200 ease-out", className)} />
);

const CopyReplyIcon: IconComponent = ({ className }) => (
	<CopyIcon className={cn("animate-in zoom-in-75 fade-in duration-150", className)} />
);

/** Copies the whole reply, and shows a check for a moment after. */
const CopyButton: FC<MessageActionStateProps> = ({ children }) => {
	const copyToClipboard = useShellCopyText();
	const { copy, disabled } = useActionBarCopy({ copyToClipboard });
	const copied = useAuiState((s) => s.message.isCopied);
	return children({
		icon: copied ? CopiedIcon : CopyReplyIcon,
		tooltip: "Copy",
		disabled,
		run: () => void copy(),
	});
};

/** Downloads the whole reply as a Markdown file (as assistant-ui's ExportMarkdown does). */
const ExportButton: FC<MessageActionStateProps> = ({ children }) => {
	const aui = useAui();
	const exportable = useAuiState(
		(s) =>
			s.message.status?.type !== "running" &&
			s.message.parts.some((part) => part.type === "text" && part.text.length > 0),
	);
	return children({
		icon: DownloadIcon,
		disabled: !exportable,
		run: () => {
			const content = aui.message().getCopyText();
			if (content) downloadMarkdown(content);
		},
	});
};

function downloadMarkdown(content: string): void {
	const url = URL.createObjectURL(new Blob([content], { type: "text/markdown" }));
	const link = document.createElement("a");
	link.href = url;
	link.download = `message-${Date.now()}.md`;
	link.rel = "noopener";
	document.body.append(link);
	link.click();
	link.remove();
	setTimeout(() => URL.revokeObjectURL(url), 40_000);
}

/**
 * kilo.chat's own `kilo.chat/message-action` contributions: Copy, Bookmark and
 * Read in the reply's action bar, and Export as Markdown in its More menu.
 * Their manifest priority keeps them ordered and ahead of other plugins' actions.
 */
export const BUILTIN_MESSAGE_ACTIONS: Readonly<Record<string, MessageActionImplementation>> = {
	copy: { Button: CopyButton },
	bookmark: { Button: BookmarkButton },
	read: { Button: ReadReplyButton },
	export: { Button: ExportButton },
};
