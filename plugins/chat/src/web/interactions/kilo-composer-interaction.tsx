import type { ReactNode } from "react";
import type { FormInfo, PermissionRequest } from "@kilocode/client";

import { isPlanFollowupForm } from "../plan/plan-followup";
import { usePendingInteractions } from "./PendingInteractionsContext";
import {
	byCreation,
	subagentOriginOf,
	type PendingInteractions,
	type SubagentOrigin,
} from "./pending-interactions";
import { KiloPermissionCard } from "./kilo-permission-card";
import { KiloQuestionQuestionnaire } from "./kilo-question-card";

type PendingComposerInteraction =
	| { kind: "permission"; request: PermissionRequest; origin: SubagentOrigin | undefined }
	| { kind: "question"; request: FormInfo; origin: SubagentOrigin | undefined };

function oldestPendingInteraction(
	interactions: PendingInteractions,
): PendingComposerInteraction | null {
	// The plan follow-up is answered by Approve (plan card, plan pane) or the composer's Refine.
	const questions = interactions.questions.filter((question) => !isPlanFollowupForm(question));
	const pending: PendingComposerInteraction[] = [
		...interactions.permissions.map((request) => ({
			kind: "permission" as const,
			request,
			origin: subagentOriginOf(interactions, request.sessionID),
		})),
		...questions.map((request) => ({
			kind: "question" as const,
			request,
			origin: subagentOriginOf(interactions, request.sessionID),
		})),
	];
	return pending.toSorted((a, b) => byCreation(a.request, b.request))[0] ?? null;
}

/** The dock's prompt: the chat family's oldest pending prompt in place of the composer (`fallback`). */
export const KiloComposerInteraction = ({ fallback }: { fallback: ReactNode }) => (
	<PendingInteractionPrompt fallback={fallback} />
);

/**
 * The oldest permission or question waiting in the enclosing scope (the
 * chat's own session and its subagents), or `fallback` when none is.
 * `acceptOnEnter` lets exactly one visible surface own the Enter shortcut
 * when the same prompt renders in the chat and a subagent pane at once.
 */
export const PendingInteractionPrompt = ({
	fallback,
	acceptOnEnter = true,
}: {
	fallback: ReactNode;
	acceptOnEnter?: boolean;
}) => {
	const interactions = usePendingInteractions();
	const activeInteraction = oldestPendingInteraction(interactions);

	if (!activeInteraction) return fallback;
	switch (activeInteraction.kind) {
		case "permission":
			return (
				<KiloPermissionCard
					key={activeInteraction.request.id}
					request={activeInteraction.request}
					origin={activeInteraction.origin}
					acceptOnEnter={acceptOnEnter}
				/>
			);
		case "question":
			return (
				<KiloQuestionQuestionnaire
					key={activeInteraction.request.id}
					request={activeInteraction.request}
					origin={activeInteraction.origin}
				/>
			);
		default: {
			const _exhaustive: never = activeInteraction;
			return _exhaustive;
		}
	}
};
