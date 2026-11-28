import { type FormEvent, useState } from "react";
import type { FormInfo } from "@kilocode/client";
import { CircleAlertIcon, MessageCircleQuestionMarkIcon, ShieldAlertIcon } from "lucide-react";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Questionnaire,
	QuestionnaireChoice,
	QuestionnaireChoiceDescription,
	QuestionnaireChoices,
	QuestionnaireError,
	QuestionnaireInput,
	QuestionnaireItem,
	QuestionnaireNext,
	QuestionnairePrevious,
	QuestionnaireProgress,
	QuestionnaireSubmit,
	QuestionnaireTitle,
} from "@kilo-desktop/ui/components/questionnaire";

import { useChatStore } from "../runtime/store/hooks";
import { ComposerShell } from "../thread/composer-shelf";
import { questionOptionWarnings, usePermissionRenderers } from "./permission-renderers";
import type { SubagentOrigin } from "./pending-interactions";
import { questionsOfForm, type KiloQuestion } from "./questions-of-form";

const questionName = (index: number) => `question-${index}`;

const buildQuestionnaireItems = (questions: readonly KiloQuestion[]) =>
	questions.map((question, index) => ({
		name: questionName(index),
		required: true as const,
		choices: question.options.map((option) => ({ value: option.label })),
	}));

export const encodeAnswersFromFormData = (
	questions: readonly KiloQuestion[],
	formData: FormData,
): string[][] =>
	questions.map((question, index) => {
		const name = questionName(index);
		const rawValues = question.multiple ? formData.getAll(name) : [formData.get(name)];

		return rawValues.flatMap((value) => {
			if (typeof value !== "string") return [];
			const trimmed = value.trim();
			if (!trimmed) return [];
			return [trimmed];
		});
	});

const NO_STORE = "Kilo isn't available right now.";

/**
 * An agent question (the question tool's form) in the Questionnaire style,
 * answered or dismissed through the window's `ChatStore` on the session that
 * asked (a subagent's question on its own session).
 */
export const KiloQuestionQuestionnaire = ({
	request,
	origin,
}: {
	request: FormInfo;
	/** Set when a subagent, not the chat's own session, asked the question. */
	origin?: SubagentOrigin | undefined;
}) => {
	const store = useChatStore();
	const [submissionState, setSubmissionState] = useState<"reply" | "reject" | null>(null);
	const [error, setError] = useState<string | null>(null);

	const renderers = usePermissionRenderers();
	const questions = questionsOfForm(request);
	const items = buildQuestionnaireItems(questions);

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (submissionState !== null) return;

		const answers = encodeAnswersFromFormData(questions, new FormData(event.currentTarget));
		if (answers.some((answer) => answer.length === 0)) return;

		if (!store) {
			setError(NO_STORE);
			return;
		}
		setSubmissionState("reply");
		setError(null);

		void (async () => {
			try {
				await store.replyToQuestion(request.sessionID, request.id, answers);
			} catch (err) {
				setError(err instanceof Error ? err.message : "Could not submit answers.");
				setSubmissionState(null);
			}
		})();
	};

	const rejectRequest = async () => {
		if (!store) {
			setError(NO_STORE);
			return;
		}
		setSubmissionState("reject");
		setError(null);

		try {
			await store.rejectQuestion(request.sessionID, request.id);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not reject the request.");
			setSubmissionState(null);
		}
	};

	const isBusy = submissionState !== null;

	return (
		<ComposerShell data-qa-id="kilo-question-questionnaire" className="gap-4 p-4">
			<p className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs font-medium">
				<MessageCircleQuestionMarkIcon
					className="text-primary size-3.5 shrink-0"
					aria-hidden="true"
				/>
				<span className="truncate">
					{origin
						? origin.title
							? `Question from subagent: ${origin.title}`
							: "Question from a subagent"
						: "Question from the agent"}
				</span>
			</p>
			<Questionnaire
				items={items}
				onSubmit={handleSubmit}
				className="gap-4"
				aria-label="Agent questions"
			>
				<QuestionnaireProgress />
				{questions.map((question, index) => {
					const name = questionName(index);
					const customAllowed = question.custom;
					const hasChoices = question.options.length > 0;

					return (
						<QuestionnaireItem key={name} name={name} required multiple={question.multiple}>
							<QuestionnaireTitle>{question.question}</QuestionnaireTitle>
							{hasChoices || customAllowed ? (
								<QuestionnaireChoices>
									{question.options.map((option) => (
										<QuestionnaireChoice key={option.label} value={option.label}>
											<span className="font-medium">{option.label}</span>
											{option.description ? (
												<QuestionnaireChoiceDescription>
													{option.description}
												</QuestionnaireChoiceDescription>
											) : null}
											{questionOptionWarnings(renderers, option).map((warning) => (
												<span
													key={warning}
													data-slot="questionnaire-choice-warning"
													className="text-destructive flex items-start gap-1.5 text-xs font-medium"
												>
													<ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0" />
													<span>{warning}</span>
												</span>
											))}
										</QuestionnaireChoice>
									))}
									{customAllowed ? (
										<QuestionnaireInput
											aria-label="Other answer"
											placeholder="Type another answer…"
											disabled={isBusy}
										/>
									) : null}
								</QuestionnaireChoices>
							) : null}
							<QuestionnaireError />
						</QuestionnaireItem>
					);
				})}
				<div className="flex flex-col gap-2">
					<div className="flex items-center justify-between gap-2">
						<div className="flex items-center gap-2">
							<Button
								type="button"
								variant="ghost"
								onClick={() => void rejectRequest()}
								disabled={isBusy}
							>
								{submissionState === "reject" ? (
									<Spinner data-icon="inline-start" aria-hidden="true" />
								) : null}
								Dismiss
							</Button>
							<QuestionnairePrevious disabled={isBusy} />
						</div>
						<div className="flex items-center gap-2">
							<QuestionnaireNext disabled={isBusy} />
							<QuestionnaireSubmit disabled={isBusy}>
								{submissionState === "reply" ? (
									<Spinner data-icon="inline-start" aria-hidden="true" />
								) : null}
								Submit
							</QuestionnaireSubmit>
						</div>
					</div>
					{error ? (
						<div className="text-destructive flex min-w-0 items-center gap-2 text-xs">
							<CircleAlertIcon className="size-3.5 shrink-0" />
							<span className="truncate">{error}</span>
						</div>
					) : null}
				</div>
			</Questionnaire>
		</ComposerShell>
	);
};
