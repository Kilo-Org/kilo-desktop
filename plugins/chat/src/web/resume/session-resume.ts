import type { OpenCodeServerMessage, OpenCodeThreadState } from "@assistant-ui/react-opencode";

import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { directoryClient } from "../runtime/kilo-client";
import { SNAPSHOT_INITIALIZATION, type PromptModelRef } from "../runtime/prompt-options";
import { withMcpWarmup } from "../runtime/with-mcp-warmup";

export type ResumeGuards = {
	readonly hasActiveSubagents: boolean;
	readonly hasPendingInteractions: boolean;
	/** Kilo reported the chat's last turn as failed (kilo.core's `lastError`). */
	readonly hasTurnError: boolean;
};

export type ResumeTarget =
	| {
			readonly kind: "assistant";
			readonly reason: "interrupted" | "stopped";
			readonly sessionID: string;
			readonly directory: string;
			readonly messageID: string;
			readonly model?: PromptModelRef;
	  }
	| {
			readonly kind: "user";
			readonly reason: "interrupted";
			readonly sessionID: string;
			readonly directory: string;
			readonly messageID: string;
			readonly agent?: string;
			readonly model?: PromptModelRef;
			readonly variant?: string;
			readonly system?: string;
	  };

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const nonEmptyString = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0 ? value : undefined;

const extractModel = (providerID: unknown, modelID: unknown): PromptModelRef | undefined => {
	const provider = nonEmptyString(providerID);
	const model = nonEmptyString(modelID);
	return provider && model ? { providerID: provider, modelID: model } : undefined;
};

const isBlockedUserPart = (part: unknown): boolean =>
	isRecord(part) && (part.type === "subtask" || part.type === "compaction");

const isBackgroundSyntheticPart = (part: unknown): boolean =>
	isRecord(part) &&
	part.type === "text" &&
	part.synthetic === true &&
	isRecord(part.metadata) &&
	part.metadata.background === true;

const hasUserContentPart = (parts: readonly unknown[]): boolean =>
	parts.some((part) => {
		if (!isRecord(part) || part.synthetic === true || part.ignored === true) return false;
		if (part.type === "file") return true;
		return part.type === "text" && nonEmptyString(part.text) !== undefined;
	});

const hasCompletedPlanExit = (messages: readonly OpenCodeServerMessage[]): boolean =>
	messages.some((message) =>
		message.parts.some(
			(part) =>
				isRecord(part) &&
				part.type === "tool" &&
				part.tool === "plan_exit" &&
				isRecord(part.state) &&
				part.state.status === "completed",
		),
	);

const isActiveRunState = (state: OpenCodeThreadState["runState"]): boolean =>
	state.type === "streaming" || state.type === "cancelling" || state.type === "reverting";

/**
 * Drops background results nothing has answered, as the server's
 * `KiloSessionContinuation.target` does before choosing the turn to resume:
 * a job's wake-up note is not the prompt a resume belongs to.
 */
const withoutUnansweredBackground = (
	messages: readonly OpenCodeServerMessage[],
): OpenCodeServerMessage[] => {
	const answered = new Set(
		messages.flatMap((message) =>
			message.info?.role === "assistant" ? [message.info.parentID] : [],
		),
	);
	return messages.filter(
		(message) =>
			message.info?.role !== "user" ||
			answered.has(message.info.id) ||
			!message.parts.some(isBackgroundSyntheticPart),
	);
};

/**
 * Resolves whether a chat's trailing turn was interrupted and can be resumed
 * without adding a new user prompt. Mirrors Kilo CLI's `KiloSessionContinuation.target`
 * and `resumeSession` handler guards, plus trailing unanswered user turns when
 * the app closed before any assistant message was created. Callers pass no
 * state while the chat runs, which covers the handler's run guard.
 */
export function resolveResumeTarget(
	state: OpenCodeThreadState | undefined,
	guards: ResumeGuards,
): ResumeTarget | undefined {
	if (!state?.session || state.loadState.type !== "ready") return undefined;
	// The handler also refuses while a `suggest` follow-up is pending; the desktop
	// has no suggestion surface to read one from, so that refusal becomes a toast.
	if (guards.hasActiveSubagents || guards.hasPendingInteractions) return undefined;
	if (state.sessionStatus?.type !== "idle" || isActiveRunState(state.runState)) return undefined;
	if (Object.keys(state.pendingUserMessages).length > 0) return undefined;
	if (state.session.revert || state.session.time?.archived) return undefined;

	const directory = nonEmptyString(state.session.directory);
	if (!directory) return undefined;

	const ordered: OpenCodeServerMessage[] = [];
	for (const id of state.messageOrder) {
		const message = state.messagesById[id];
		if (message) ordered.push(message);
	}
	const messages = withoutUnansweredBackground(ordered);
	const last = messages.at(-1);
	if (!last?.info) return undefined;

	if (last.info.role === "assistant") {
		if (last.info.summary === true) return undefined;
		const lastUserIndex = messages.findLastIndex((message) => message.info?.role === "user");
		if (lastUserIndex < 0) return undefined;
		const user = messages[lastUserIndex]!;
		if (last.info.parentID !== user.id) return undefined;
		if (user.parts.some(isBlockedUserPart)) return undefined;
		if (hasCompletedPlanExit(messages.slice(lastUserIndex + 1))) return undefined;

		const userModelRecord =
			user.info?.role === "user" && isRecord(user.info.model) ? user.info.model : undefined;
		// The resumed loop runs on the last user message's model, so it wins here and
		// the assistant message's model is the fallback.
		const model =
			extractModel(userModelRecord?.providerID, userModelRecord?.modelID) ??
			extractModel(last.info.providerID, last.info.modelID);

		if (last.info.error) {
			if (isRecord(last.info.error) && last.info.error.name === "MessageAbortedError") {
				return {
					kind: "assistant",
					reason: "stopped",
					sessionID: state.session.id,
					directory,
					messageID: last.id,
					...(model ? { model } : {}),
				};
			}
			return undefined;
		}

		// Only these two, as the server's continuation guard: it refuses a resume
		// for any other finish (`"unknown"` included), so offering one would fail.
		if (!last.info.finish || last.info.finish === "tool-calls") {
			return {
				kind: "assistant",
				reason: "interrupted",
				sessionID: state.session.id,
				directory,
				messageID: last.id,
				...(model ? { model } : {}),
			};
		}

		return undefined;
	}

	if (last.info.role === "user") {
		// A prompt Kilo failed to run (unknown model or agent) was not interrupted: the
		// transcript already says why, and re-sending it would fail the same way.
		if (guards.hasTurnError) return undefined;
		if (last.parts.some(isBlockedUserPart) || last.parts.some(isBackgroundSyntheticPart)) {
			return undefined;
		}
		if (!hasUserContentPart(last.parts)) return undefined;

		const infoRecord = last.info as unknown as Record<string, unknown>;
		const modelRecord = isRecord(infoRecord.model) ? infoRecord.model : undefined;
		const model = extractModel(modelRecord?.providerID, modelRecord?.modelID);
		const agent = nonEmptyString(infoRecord.agent);
		const variant = nonEmptyString(modelRecord?.variant);
		const system = nonEmptyString(infoRecord.system);

		return {
			kind: "user",
			reason: "interrupted",
			sessionID: state.session.id,
			directory,
			messageID: last.id,
			...(agent ? { agent } : {}),
			...(model ? { model } : {}),
			...(variant ? { variant } : {}),
			...(system ? { system } : {}),
		};
	}

	return undefined;
}

/**
 * Resumes an interrupted turn in place: unfinished/aborted assistant turns via
 * `POST /kilocode/session/:id/resume`, and unanswered trailing user turns via
 * in-place `POST /session/:id/prompt_async` with empty `parts` so existing
 * parts are preserved without creating a duplicate user message. Kilo rewrites
 * only the message's info for that request: it saves no new parts, and its
 * `message.updated` projector upserts the message row alone, so the stored
 * parts the run reads stay as they were.
 */
export async function resumeInterruptedSession({
	connection,
	target,
}: {
	readonly connection: ServerConnection;
	readonly target: ResumeTarget;
}): Promise<void> {
	const client = withMcpWarmup(directoryClient(connection, target.directory));
	if (target.kind === "assistant") {
		await client.kilocode.resumeSession(
			{
				sessionID: target.sessionID,
				messageID: target.messageID,
				snapshotInitialization: SNAPSHOT_INITIALIZATION,
			},
			{ throwOnError: true },
		);
		return;
	}

	await client.session.promptAsync(
		{
			sessionID: target.sessionID,
			messageID: target.messageID,
			parts: [],
			...(target.agent ? { agent: target.agent } : {}),
			...(target.model ? { model: target.model } : {}),
			...(target.variant ? { variant: target.variant } : {}),
			...(target.system ? { system: target.system } : {}),
			snapshotInitialization: SNAPSHOT_INITIALIZATION,
		},
		{ throwOnError: true },
	);
}
