import { SlashIcon } from "lucide-react";
import type { FC } from "react";

import { SLASH_CATEGORY_ICONS } from "../slash-commands/kilo-slash-icons";
import {
	groupSlashCommands,
	searchSlashCommands,
	type SlashMenuCommand,
} from "../slash-commands/merge-slash-commands";
import {
	useRunClientSlashCommand,
	type SlashCommandsState,
} from "../slash-commands/client-slash-commands";
import type { DirectiveFormatter } from "./directive";
import {
	ComposerTypeahead,
	leadingSlashTrigger,
	type TypeaheadCategory,
	type TypeaheadItem,
} from "./editor/composer-typeahead";

const toItem = (command: SlashMenuCommand): TypeaheadItem => ({
	id: command.id,
	type: command.category,
	label: command.label,
	...(command.description ? { description: command.description } : {}),
	icon: SLASH_CATEGORY_ICONS[command.category],
});

/**
 * The `/` menu: client commands (Actions) and Kilo's commands, skills and
 * MCP prompts for the chat's folder, browsable by category once there are
 * several. Picking a server command leaves its chip for the person to add
 * arguments and send; picking a client command runs it and clears the draft.
 */
export const KiloSlashTrigger: FC<{
	slash: SlashCommandsState;
	formatter: DirectiveFormatter;
}> = ({ slash, formatter }) => {
	const { commands, isServerPending } = slash;
	const runClientCommand = useRunClientSlashCommand();
	const groups = groupSlashCommands(commands);
	const categories: TypeaheadCategory[] = groups.map(({ id, label }) => ({
		id,
		label,
		icon: SLASH_CATEGORY_ICONS[id],
	}));
	const itemsFor = (query: string, categoryId: string | null) =>
		(categoryId === null
			? searchSlashCommands(query, commands)
			: (groups.find((group) => group.id === categoryId)?.items ?? [])
		).map(toItem);
	const onPick = (item: TypeaheadItem) => {
		const clientKey = commands.find((command) => command.id === item.id)?.clientKey;
		return clientKey
			? ({ kind: "run", run: () => runClientCommand(clientKey) } as const)
			: ({ kind: "insert" } as const);
	};

	return (
		<ComposerTypeahead
			label="Commands"
			triggerFn={leadingSlashTrigger}
			categories={categories}
			itemsFor={itemsFor}
			onPick={onPick}
			formatter={formatter}
			isLoading={isServerPending}
			fallbackIcon={SlashIcon}
		/>
	);
};
