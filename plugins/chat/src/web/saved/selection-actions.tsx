import type { FC } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions, useKernel } from "@kilo-desktop/kernel/web";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	CHAT_PLUGIN_ID,
	SelectionAction,
	type SelectionActionButton,
	type SelectionActionContext,
} from "../../contracts";

type ActionContribution = Contribution<typeof SelectionAction>;

const BUTTON =
	"text-foreground hover:bg-state-hover disabled:pointer-events-none disabled:opacity-50 flex h-[26px] shrink-0 items-center gap-1.5 rounded-[6px] px-2 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

/**
 * A stable `data-qa-id` for a contribution's button: kilo.chat's built-ins
 * keep `chat-selection-menu-<id>` (`save`, `remove`, `copy`); other plugins
 * include their plugin id so their ids can't collide with the built-ins.
 */
export function selectionActionQaId(contribution: ActionContribution): string {
	return contribution.pluginId === CHAT_PLUGIN_ID
		? `chat-selection-menu-${contribution.id}`
		: `chat-selection-menu-${contribution.pluginId}.${contribution.id}`;
}

interface DrawProps {
	readonly contribution: ActionContribution;
	readonly context: SelectionActionContext;
	readonly button: SelectionActionButton;
	readonly onDismiss: () => void;
}

const SelectionActionDraw: FC<DrawProps> = ({ contribution, context, button, onDismiss }) => {
	const kernel = useKernel();
	if (button.hidden) return null;
	const Icon = button.icon;
	const visibleLabel = button.iconOnly ? null : (button.label ?? contribution.metadata.title);
	const accessibleName = button.ariaLabel ?? visibleLabel ?? contribution.metadata.title;
	const run = () => {
		const report = (error: unknown) =>
			kernel.kernelSdk.logger.error(`Selection action "${contribution.key}" failed`, error);
		try {
			const result = button.run
				? button.run()
				: contribution.implementation?.run
					? contribution.implementation.run(context)
					: contribution.metadata.command
						? kernel.commands.execute(contribution.metadata.command, context)
						: undefined;
			if (
				result !== undefined &&
				typeof (result as { readonly then?: unknown }).then === "function"
			) {
				void Promise.resolve(result).catch(report);
			}
		} catch (error) {
			report(error);
		}
		if (!button.keepOpen) onDismiss();
	};
	return (
		<>
			{button.dividerBefore ? (
				<span
					aria-hidden="true"
					data-selection-menu-divider
					className="bg-border h-4 w-px shrink-0 first:hidden"
				/>
			) : null}
			<button
				type="button"
				aria-label={accessibleName}
				disabled={button.disabled}
				data-qa-id={selectionActionQaId(contribution)}
				className={cn(BUTTON, button.iconOnly && "w-[26px] justify-center px-0")}
				onClick={run}
			>
				{Icon ? (
					<span aria-hidden="true" className="flex shrink-0 items-center">
						<Icon className="size-3.5" />
					</span>
				) : null}
				{visibleLabel ? <span className="max-w-[16rem] truncate">{visibleLabel}</span> : null}
			</button>
		</>
	);
};

interface ItemProps {
	readonly contribution: ActionContribution;
	readonly context: SelectionActionContext;
	readonly onDismiss: () => void;
}

const ContributedSelectionAction: FC<ItemProps> = ({ contribution, context, onDismiss }) => {
	const Button = contribution.implementation?.Button;
	if (!Button) {
		return (
			<SelectionActionDraw
				contribution={contribution}
				context={context}
				button={{}}
				onDismiss={onDismiss}
			/>
		);
	}
	return (
		<Button context={context}>
			{(button) => (
				<SelectionActionDraw
					contribution={contribution}
					context={context}
					button={button}
					onDismiss={onDismiss}
				/>
			)}
		</Button>
	);
};

/** The `kilo.chat/selection-action` contributions, highest priority first. */
export const SelectionActionItems: FC<{
	readonly context: SelectionActionContext;
	readonly onDismiss: () => void;
}> = ({ context, onDismiss }) => {
	const contributions = useExtensions(SelectionAction);
	return (
		<>
			{contributions.map((contribution) =>
				contribution.implementation ? (
					<RenderContribution
						key={contribution.key}
						contribution={contribution}
						props={{ contribution, context, onDismiss }}
						select={() => ContributedSelectionAction}
					/>
				) : contribution.metadata.command ? (
					<ContributedSelectionAction
						key={contribution.key}
						contribution={contribution}
						context={context}
						onDismiss={onDismiss}
					/>
				) : null,
			)}
		</>
	);
};
