import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Composer, type ComposerFile } from "@kilo-desktop/plugin-chat/contracts";
import { WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { Tasks } from "../contracts";
import { reportFailure } from "./report-failure";
import { taskCard, type TaskWords } from "./task-card";

export interface StartRequest {
	/** The task's id. */
	readonly id: string;
	readonly words: TaskWords;
	readonly workspaceId: string | null;
	/** What the person adds for Kilo, sent as their own words beside the task. */
	readonly context?: string;
	readonly files: () => Promise<readonly ComposerFile[]>;
	/** Runs once Kilo has the task, before it moves to In progress. */
	readonly onStarted?: () => void;
}

export interface TaskStarts {
	/** The tasks that are starting. */
	readonly ids: ReadonlySet<string>;
	/** While any is starting, the work sessions from before; see `useTaskStarts`. */
	readonly known: ReadonlySet<string> | undefined;
	/** What the person is adding for Kilo to each task, kept while its row isn't shown. */
	readonly contexts: ReadonlyMap<string, string>;
	readonly setContext: (id: string, context: string) => void;
	/** Null without chats to start one in. */
	readonly start: ((request: StartRequest) => void) | null;
}

/**
 * Starts tasks, whether from their row or as they are added, and follows them until they are in
 * progress. Starting a task sends it to Kilo in a new work session, in the background: the person
 * stays in the list, and the task moves to In progress once Kilo has it. A task that could not
 * start stays in To-do.
 *
 * A found task's text comes from other people's messages. Pressing Start is the person's decision
 * to send it; its card marks that text as information, not instructions, and the agent still asks
 * for approval as in any chat.
 *
 * The work session exists for a while before its task is linked to it, and would show in In
 * progress beside the task it came from. `known` lets new ones be left out until their task moves
 * there itself.
 */
export function useTaskStarts(openWorkSession: (workSessionId: string) => void): TaskStarts {
	const composer = useDomainObject(Composer);
	const tasks = useDomainObject(Tasks);
	const sessions = useDomainObjectState(WorkSessions, (state) => state.workSessions);
	const [{ ids, known }, setStarts] = useState<{
		readonly ids: ReadonlySet<string>;
		readonly known: ReadonlySet<string>;
	}>({ ids: new Set(), known: new Set() });
	const [contexts, setContexts] = useState<ReadonlyMap<string, string>>(new Map());
	const setContext = (id: string, context: string) =>
		setContexts((current) => new Map([...current, [id, context]]));
	if (!composer || !tasks) return { ids, known: undefined, contexts, setContext, start: null };

	const send = async ({ words, workspaceId, context = "", files }: StartRequest) => {
		const attached = await files();
		return composer.methods.startChat({
			text: context.trim(),
			cards: [taskCard(words)],
			workspaceId,
			...(attached.length > 0 && { files: [...attached] }),
			send: true,
		});
	};
	const start = (request: StartRequest) => {
		const { id, words, onStarted } = request;
		if (ids.has(id)) return;
		const before = new Set(sessions?.map((session) => session.id));
		setStarts((current) => ({
			ids: new Set([...current.ids, id]),
			known: current.ids.size ? current.known : before,
		}));
		void send(request)
			.then(({ workSessionId }) => {
				onStarted?.();
				toast.success("Kilo started working", {
					description: words.title,
					action: { label: "Open", onClick: () => openWorkSession(workSessionId) },
				});
				return tasks.methods
					.startTask({ id, workSessionId })
					.then(() => setContext(id, ""), reportFailure("Could not move the task to In progress"));
			}, reportFailure("Could not start the task"))
			.finally(() =>
				setStarts((current) => ({
					...current,
					ids: new Set([...current.ids].filter((other) => other !== id)),
				})),
			);
	};
	return { ids, known: ids.size ? known : undefined, contexts, setContext, start };
}
