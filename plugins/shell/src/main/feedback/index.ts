import { KernelFlags, KernelOs, mainHost, type PluginSdk } from "@kilo-desktop/kernel";

import { isOnboardingFinished, Onboarding, SurveyPrompt } from "../../contracts";
import type { TrackShellEvent } from "../telemetry";
import { SURVEY_CAMPAIGN, type SurveyCampaign } from "./campaign";
import {
	EMPTY_SURVEY_RECORD,
	isSurveyDue,
	localDay,
	recordAnswer,
	recordLaunch,
	surveyLink,
	type SurveyRecord,
} from "./policy";

const SURVEY_PROMPT_FLAG = "survey-prompt";

/** How long after launch a due prompt waits, so it never lands while the window is still loading. */
const SHOW_AFTER_MS = 30_000;

export interface SurveyPromptOptions {
	readonly campaign?: SurveyCampaign;
	readonly showAfterMs?: number;
	/** Today's local day, `YYYY-MM-DD`. */
	readonly today?: () => string;
}

/**
 * Owns the survey prompt's lifecycle in main. Each launch is counted once per
 * local day in kilo.shell's `survey-prompt` kv; the prompt becomes visible
 * `showAfterMs` after launch once it is due (`policy.ts`), re-checked when the
 * `survey-prompt` flag or onboarding changes, and hides again if the flag goes
 * off. Declining, or accepting once the survey opened, records the campaign as
 * answered, so only a new campaign id asks again; an unanswered prompt
 * (including one whose survey failed to open) shows again next launch. The
 * launch count and the saved answer are best effort: a storage failure is
 * logged, never thrown (the count runs in kilo.shell's register(), where a
 * throw would fail the plugin).
 */
export function provideSurveyPrompt(
	sdk: PluginSdk,
	track: TrackShellEvent,
	options: SurveyPromptOptions = {},
): void {
	const campaign = options.campaign ?? SURVEY_CAMPAIGN;
	const showAfterMs = options.showAfterMs ?? SHOW_AFTER_MS;
	const store = mainHost(sdk).storage.kv<SurveyRecord>({
		namespace: "survey-prompt",
		defaults: EMPTY_SURVEY_RECORD,
	});
	const today = options.today?.() ?? localDay(new Date());
	const saved = store.snapshot();
	const launched = recordLaunch(saved, today);
	try {
		if (launched !== saved) store.set(launched);
	} catch (error) {
		sdk.logger.warn(
			`Could not count today's launch for the survey prompt: ${error instanceof Error ? error.message : String(error)}`,
		);
	}

	sdk.domainObjects.provide(SurveyPrompt, (ctx) => {
		let timer: ReturnType<typeof setTimeout> | undefined;

		const due = () => {
			const flags = ctx.domainObjects.get(KernelFlags)?.getState();
			const onboarding = ctx.domainObjects.get(Onboarding)?.getState();
			return isSurveyDue({
				record: store.snapshot(),
				campaign,
				enabled: flags?.ready === true && flags.flags[SURVEY_PROMPT_FLAG]?.value === true,
				onboarded: onboarding !== undefined && isOnboardingFinished(onboarding),
			});
		};

		const show = () => {
			timer = undefined;
			if (!due() || ctx.state.visible) return;
			ctx.setState({ visible: true });
			track("survey-prompt-shown", { campaign: campaign.id });
		};

		const follow = () => {
			if (due()) {
				if (!ctx.state.visible && timer === undefined) timer = setTimeout(show, showAfterMs);
				return;
			}
			clearTimeout(timer);
			timer = undefined;
			if (ctx.state.visible) ctx.setState({ visible: false });
		};

		const hide = () => {
			clearTimeout(timer);
			timer = undefined;
			ctx.setState({ visible: false });
		};

		const answer = (event: "survey-prompt-accepted" | "survey-prompt-declined") => {
			try {
				store.set(recordAnswer(store.snapshot(), campaign.id));
			} catch (error) {
				sdk.logger.warn(
					`Could not save the survey answer; the prompt will show again next launch: ${error instanceof Error ? error.message : String(error)}`,
				);
			}
			hide();
			track(event, { campaign: campaign.id });
		};

		ctx.onDispose(() => clearTimeout(timer));

		return {
			initialState: { visible: false },
			methods: {
				accept: async () => {
					const link = surveyLink(campaign);
					const opened =
						link !== null &&
						(await ctx.domainObjects.get(KernelOs)?.methods.openExternal({ url: link })) === true;
					if (opened) {
						answer("survey-prompt-accepted");
						return;
					}
					sdk.logger.warn("Could not open the survey; the prompt will show again next launch.");
					hide();
				},
				decline: () => answer("survey-prompt-declined"),
			},
			start() {
				const flags = ctx.domainObjects.get(KernelFlags);
				if (flags) ctx.onDispose(flags.subscribe(follow));
				const onboarding = ctx.domainObjects.get(Onboarding);
				if (onboarding) ctx.onDispose(onboarding.subscribe(follow));
				follow();
			},
		};
	});
}
