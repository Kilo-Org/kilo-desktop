import { KernelFlags, KernelOs, mainHost, type PluginSdk } from "@kilo-desktop/kernel";

import { Onboarding, SurveyPrompt } from "../../contracts";
import type { TrackShellEvent } from "../telemetry";
import { SURVEY_CAMPAIGN, type SurveyCampaign } from "./campaign";
import {
	EMPTY_SURVEY_RECORD,
	isSurveyDue,
	localDay,
	recordAnswer,
	recordLaunch,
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
 * off. Accepting or declining records the campaign as answered, so only a new
 * campaign id asks again; an unanswered prompt shows again next launch.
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
	if (launched !== saved) store.set(launched);

	sdk.domainObjects.provide(SurveyPrompt, (ctx) => {
		let timer: ReturnType<typeof setTimeout> | undefined;

		const due = () => {
			const flags = ctx.domainObjects.get(KernelFlags)?.getState();
			const onboarding = ctx.domainObjects.get(Onboarding)?.getState();
			return isSurveyDue({
				record: store.snapshot(),
				campaign,
				enabled: flags?.ready === true && flags.flags[SURVEY_PROMPT_FLAG]?.value === true,
				onboarded: onboarding?.outcome != null,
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

		const answer = (event: "survey-prompt-accepted" | "survey-prompt-declined") => {
			store.set(recordAnswer(store.snapshot(), campaign.id));
			clearTimeout(timer);
			timer = undefined;
			ctx.setState({ visible: false });
			track(event, { campaign: campaign.id });
		};

		ctx.onDispose(() => clearTimeout(timer));

		return {
			initialState: { visible: false },
			methods: {
				accept: async () => {
					answer("survey-prompt-accepted");
					if (campaign.url === "") return;
					const url = new URL(campaign.url);
					url.searchParams.set("campaign", campaign.id);
					await ctx.domainObjects.get(KernelOs)?.methods.openExternal({ url: url.href });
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
