import { ChevronDownIcon } from "lucide-react";
import { useState, type FC } from "react";

import type { ModelPickerProps } from "@kilo-desktop/plugin-work-sessions/contracts";

import type { ComposerContext } from "../../contracts";
import { Popover, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ChatModelSelectionProvider } from "./ChatModelSelectionContext";
import { useModelCatalog } from "./composer-selection";
import { KiloModelSelectorContent, KiloModelTrigger } from "./kilo-model-selector";
import { modelRefToId, parseModelId } from "./model-catalog";

/**
 * The composer's model picker for a settings field (kilo.work-sessions'
 * `model-picker` point): the same catalog, rail, search and favourites, but
 * the value is the field's, and nothing is remembered for new chats.
 */
export const SettingsModelPicker: FC<ModelPickerProps> = ({
	value,
	onChange,
	effort,
	onEffortChange,
	disabled,
	"aria-label": ariaLabel,
}) => {
	const { catalog, isPending, isFollowingAccount, refresh } = useModelCatalog();
	const model = value ? (parseModelId(value) ?? undefined) : undefined;
	const efforts = model
		? catalog?.models.find((entry) => entry.id === modelRefToId(model))?.efforts
		: undefined;
	const selection = {
		model,
		setModel: (next: NonNullable<typeof model>) => onChange(modelRefToId(next)),
		effort: effort ?? undefined,
		setEffort: (next: string) => onEffortChange?.(next),
		name: undefined,
		efforts: Array.isArray(efforts) ? efforts : undefined,
		catalog,
		isCatalogPending: isPending,
		isCatalogError: false,
		isCatalogFetching: isFollowingAccount,
		refreshCatalog: refresh,
	};
	return (
		<ChatModelSelectionProvider value={selection}>
			<FieldPicker
				ariaLabel={ariaLabel}
				disabled={disabled ?? false}
				showEffort={onEffortChange !== undefined}
			/>
		</ChatModelSelectionProvider>
	);
};

/** A settings field isn't in a chat; the model trigger reads only the selection. */
const NO_COMPOSER: ComposerContext = {
	workSessionId: null,
	chatId: null,
	directory: null,
	workspaceId: null,
	workspaceFolders: [],
};

const FieldPicker: FC<{ ariaLabel: string; disabled: boolean; showEffort: boolean }> = ({
	ariaLabel,
	disabled,
	showEffort,
}) => {
	const [open, setOpen] = useState(false);
	return (
		<KiloModelTrigger context={NO_COMPOSER}>
			{(trigger) => (
				<Popover open={open} onOpenChange={setOpen}>
					<PopoverTrigger
						disabled={disabled || trigger.disabled}
						aria-label={ariaLabel}
						data-qa-id="kilo-settings-model-picker"
						className={cn(
							"border-input hover:bg-state-hover flex h-8 w-full min-w-0 items-center gap-1.5 rounded-lg border pr-2 pl-2.5 text-left text-sm transition-colors",
							"disabled:bg-muted/50 disabled:text-muted-foreground disabled:pointer-events-none",
						)}
					>
						<span className="min-w-0 flex-1 truncate">{trigger.label}</span>
						<ChevronDownIcon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
					</PopoverTrigger>
					<KiloModelSelectorContent
						open={open}
						close={() => setOpen(false)}
						showEffort={showEffort}
					/>
				</Popover>
			)}
		</KiloModelTrigger>
	);
};
