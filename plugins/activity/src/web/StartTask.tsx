import { PlayIcon } from "lucide-react";
import type { KeyboardEvent, RefObject } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import { type Card, Tasks } from "../contracts";
import { passFocusOn } from "./complete-row";
import type { TaskStarts } from "./task-starts";

const MAX_CONTEXT = 10_000;

export interface TaskStart {
	readonly card: Card;
	readonly starting: boolean;
	/** What the person adds for Kilo, sent as their own words beside the task. */
	readonly context: string;
	readonly setContext: (context: string) => void;
	readonly start: () => void;
}

/** Starting a task from its row, with what the person adds for Kilo there. */
export function useTaskStart({
	card,
	workspaceId,
	rowRef,
	starts,
}: {
	/** Absent when there is nothing to start. */
	readonly card: Card | undefined;
	readonly workspaceId: string | null;
	readonly rowRef: RefObject<HTMLElement | null>;
	readonly starts: TaskStarts;
}): TaskStart | null {
	const tasks = useDomainObject(Tasks);
	if (!card || !starts.start || !tasks) return null;
	const { id } = card;
	const begin = starts.start;
	const context = starts.contexts.get(id) ?? "";
	const start = () =>
		begin({
			id,
			words: card,
			workspaceId,
			context,
			files: () =>
				Promise.all(
					(card.attachments ?? []).map((attachment) =>
						tasks.methods.readAttachment({ id, attachmentId: attachment.id }),
					),
				),
			onStarted: () => {
				if (rowRef.current) passFocusOn(rowRef.current);
			},
		});
	return {
		card,
		starting: starts.ids.has(id),
		context,
		setContext: (next) => starts.setContext(id, next),
		start,
	};
}

export function StartButton({
	task: { card, starting, start },
	variant,
	className,
}: {
	readonly task: TaskStart;
	readonly variant: "default" | "ghost";
	readonly className?: string;
}) {
	return (
		<Tooltip>
			<TooltipTrigger
				render={<Button size="sm" variant={variant} disabled={starting} focusableWhenDisabled />}
				className={className}
				aria-description={card.title}
				data-qa-id={`activity-start-${card.id}`}
				onClick={start}
			>
				{starting ? <Spinner aria-hidden /> : <PlayIcon data-icon="inline-start" aria-hidden />}
				{starting ? "Starting..." : "Start task"}
			</TooltipTrigger>
			<TooltipContent>
				{!card.manual && <p className="font-medium">{card.action}</p>}
				Kilo works on it in the background.
			</TooltipContent>
		</Tooltip>
	);
}

/** An open task's start: anything Kilo should know first, then the button. */
export function StartForm({ task }: { readonly task: TaskStart }) {
	const { card, starting, context, setContext, start } = task;
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
		event.preventDefault();
		start();
	};
	return (
		<div className="bg-card focus-within:border-ring mt-4 flex flex-col rounded-xl border p-1.5">
			<Textarea
				aria-label="Context for Kilo"
				placeholder="Add context for Kilo (optional)"
				maxLength={MAX_CONTEXT}
				value={context}
				readOnly={starting}
				className="max-h-60 min-h-10 resize-none border-transparent bg-transparent px-2 py-1.5 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent"
				data-qa-id={`activity-context-${card.id}`}
				onChange={(event) => setContext(event.target.value)}
				onKeyDown={onKeyDown}
			/>
			<StartButton task={task} variant="default" className="self-end" />
		</div>
	);
}
