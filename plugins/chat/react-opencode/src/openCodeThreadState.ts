// Kilo v2 thread state helpers. The state itself is built by kilo.chat's
// ChatStore (src/web/runtime/store), which feeds the runtime's controllers.
import type { FormInfo } from "@kilocode/client";

import type { OpenCodeThreadState } from "./types";

export const isQuestionForm = (form: Pick<FormInfo, "metadata"> | undefined): boolean =>
	form?.metadata?.kind === "question";

export const createOpenCodeThreadState = (sessionId: string): OpenCodeThreadState => ({
	sessionId,
	session: null,
	running: false,
	loadState: { type: "idle" },
	runState: { type: "idle" },
	messages: [],
	childSessionsById: {},
	pendingUserMessages: {},
	interactions: {
		permissions: { pending: {}, resolved: {} },
		questions: { pending: {}, answered: {}, rejected: {} },
	},
	sync: {},
});

/** Stable placeholder state used before a session controller is attached. */
export const EMPTY_OPENCODE_THREAD_STATE = createOpenCodeThreadState("__pending__");

/** One question of the question tool's form, in the shape question cards draw. */
export interface QuestionPrompt {
	readonly key: string;
	readonly question: string;
	readonly header: string;
	readonly options: readonly { readonly label: string; readonly description?: string }[];
	readonly multiple: boolean;
	readonly custom: boolean;
}

/** A question form's questions (`core/src/tool/plugin/question.ts`: one field per question). */
export const questionsOfForm = (form: FormInfo): QuestionPrompt[] =>
	form.fields.map((field) => {
		const options = "options" in field && Array.isArray(field.options) ? field.options : [];
		return {
			key: field.key,
			question: field.description ?? field.title ?? "",
			header: field.title ?? "",
			options: options.map((option: { label?: string; value?: unknown; description?: string }) => ({
				label: option.label ?? String(option.value ?? ""),
				...(option.description ? { description: option.description } : {}),
			})),
			multiple: field.type === "multiselect",
			custom: "custom" in field ? field.custom === true : false,
		};
	});
