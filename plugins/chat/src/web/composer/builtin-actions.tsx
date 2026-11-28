import { PlusIcon } from "lucide-react";

import type {
	ComposerActionButton,
	ComposerActionImplementation,
	ComposerActionStateProps,
} from "../../contracts";
import { useChatThread } from "../runtime/chat-thread-context";
import { agentAction } from "../selection/kilo-agent-selector";
import { approvalAction } from "../selection/kilo-approval-selector";
import { KiloModelSelectorContent, KiloModelTrigger } from "../selection/kilo-model-selector";
import {
	unavailableFoldersDraftAction,
	unavailableFoldersFooterAction,
} from "./unavailable-folders";
import { ATTACHMENT_ACCEPT } from "./attachment-files";

/** Opens the file picker and adds the chosen files to the composer. */
function AttachButton({ children }: ComposerActionStateProps<ComposerActionButton>) {
	const { composer } = useChatThread();
	return children({
		icon: PlusIcon,
		tooltip: "Add attachment",
		run: () => {
			const input = document.createElement("input");
			input.type = "file";
			input.multiple = true;
			input.hidden = true;
			input.accept = ATTACHMENT_ACCEPT;
			document.body.appendChild(input);
			input.onchange = () => {
				const files = Array.from(input.files ?? []);
				input.remove();
				composer.addFiles(files);
			};
			input.oncancel = () => input.remove();
			input.click();
		},
	});
}

/**
 * kilo.chat's own composer controls, shipped through its `composer-action`
 * point like anyone's (their manifest entries give slot, kind and order).
 */
export const BUILTIN_COMPOSER_ACTIONS: Readonly<Record<string, ComposerActionImplementation>> = {
	attach: { kind: "action", Button: AttachButton },
	agent: agentAction,
	model: { kind: "popover", Trigger: KiloModelTrigger, Content: KiloModelSelectorContent },
	approval: approvalAction,
	"unavailable-folders": unavailableFoldersFooterAction,
	"unavailable-folders-draft": unavailableFoldersDraftAction,
};
