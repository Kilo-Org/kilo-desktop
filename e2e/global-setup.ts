import {
	buildPackagedApp,
	KILO_GATEWAY_STUB_URL_ENV,
	killStrayProcesses,
} from "./utils/app-launcher.js";
import {
	CHAT_COMPLETIONS_STUB_URL_ENV,
	startChatCompletionsStub,
	type ChatCompletionsStubError,
} from "./utils/chat-completions-stub.js";
import { assertSharedHarnessDependencies } from "./utils/harness-dependencies.js";
import { prewarmKiloCli } from "./utils/kilo-cli-prewarm.js";
import { startKiloGatewayStub } from "./utils/kilo-gateway-stub.js";
import {
	chatActiveLayoutStubReplies,
	chatActiveLayoutStubTitles,
} from "./testdata/chat/active-chat-layout.js";
import { chatAttachmentStubReplies } from "./testdata/chat/attachments.js";
import {
	chatBusyQueueStubHolds,
	chatBusyQueueStubReplies,
	chatBusyQueueStubTitles,
} from "./testdata/chat/busy-queue.js";
import { chatChromeStubReplies, chatChromeStubTitles } from "./testdata/chat/chrome-controls.js";
import { chatFileMentionStubReplies } from "./testdata/chat/file-mentions.js";
import { chatFirstSendFailureStubErrors } from "./testdata/chat/first-send-failures.js";
import {
	chatFollowUpFailureStubErrors,
	chatFollowUpFailureStubReplies,
	chatFollowUpFailureStubTitles,
} from "./testdata/chat/follow-up-failure.js";
import {
	chatInvalidSendsStubGates,
	chatInvalidSendsStubReplies,
	chatInvalidSendsStubTitles,
} from "./testdata/chat/invalid-sends.js";
import { KEEP_AWAKE_HELD_PROMPT } from "./testdata/chat/keep-awake.js";
import {
	chatModelSwitchStubReplies,
	chatModelSwitchStubTitles,
} from "./testdata/chat/model-switch.js";
import {
	chatModelSwitchBusyStubGates,
	chatModelSwitchBusyStubReplies,
	chatModelSwitchBusyStubTitles,
} from "./testdata/chat/model-switch-busy.js";
import { chatMultiTurnStubReplies, chatMultiTurnStubTitles } from "./testdata/chat/multi-turn.js";
import * as responseActions from "./testdata/chat/response-actions.js";
import { chatSendKeysStubReplies } from "./testdata/chat/send-keys.js";
import { chatSmokeStubReplies, chatSmokeStubTitles } from "./testdata/chat/smoke.js";
import { sessionEdgeStubApprovals } from "./testdata/work-sessions/session-edge.js";
import { sessionNegativeStubHolds } from "./testdata/work-sessions/session-negative.js";

const CHAT_COMPLETION_ERRORS: Record<string, ChatCompletionsStubError> = {
	...chatFirstSendFailureStubErrors,
	...chatFollowUpFailureStubErrors,
};

/**
 * Runs once per Playwright invocation, before any worker launches the app.
 *
 * - Harness dependency check first: it is instant and turns a broken plugin
 *   setup into one clear error instead of every attempt failing.
 * - Package outside the first test's timeout. `package:e2e` regularly exceeds
 *   the 6-minute test budget locally (native build + pnpm deploy), which
 *   killed the worker mid-build (`write EPIPE`) and left leftover build dirs.
 * - Sweep orphaned app instances from a crashed earlier run. This kills by
 *   executable name, so it runs only here and in teardown, never while
 *   concurrent workers own live apps.
 * - Start the Kilo Gateway stub and publish its URL through `process.env`,
 *   which Playwright forwards to workers (`packagedAppLaunchEnv` reads it).
 * - Start the chat completions stub the same way, so kilo.chat's specs get a
 *   deterministic assistant reply (and chat title) instead of a real model call.
 * - Pre-warm kilo.core's packaged Kilo CLI so first-execution costs stay out
 *   of the server's startup window.
 *
 * Returns the teardown Playwright runs after the last worker exits.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
	assertSharedHarnessDependencies();
	if (process.env.SKIP_BUILD !== "true") await buildPackagedApp();
	killStrayProcesses();
	const gateway = await startKiloGatewayStub();
	process.env[KILO_GATEWAY_STUB_URL_ENV] = gateway.url;
	const chatCompletions = await startChatCompletionsStub(
		{
			...chatActiveLayoutStubReplies,
			...chatAttachmentStubReplies,
			...chatBusyQueueStubReplies,
			...chatChromeStubReplies,
			...chatSendKeysStubReplies,
			...chatSmokeStubReplies,
			...chatFileMentionStubReplies,
			...chatMultiTurnStubReplies,
			...chatModelSwitchStubReplies,
			...chatModelSwitchBusyStubReplies,
			...chatFollowUpFailureStubReplies,
			...chatInvalidSendsStubReplies,
			...responseActions.stubReplies,
		},
		{
			...chatSmokeStubTitles,
			...chatChromeStubTitles,
			...chatActiveLayoutStubTitles,
			...chatBusyQueueStubTitles,
			...chatMultiTurnStubTitles,
			...chatModelSwitchStubTitles,
			...chatModelSwitchBusyStubTitles,
			...chatFollowUpFailureStubTitles,
			...chatInvalidSendsStubTitles,
		},
		CHAT_COMPLETION_ERRORS,
		[...sessionNegativeStubHolds, ...chatBusyQueueStubHolds, KEEP_AWAKE_HELD_PROMPT],
		sessionEdgeStubApprovals,
		[...chatInvalidSendsStubGates, ...chatModelSwitchBusyStubGates],
	);
	process.env[CHAT_COMPLETIONS_STUB_URL_ENV] = chatCompletions.url;
	const teardown = async () => {
		try {
			await Promise.all([gateway.close(), chatCompletions.close()]);
		} finally {
			delete process.env[KILO_GATEWAY_STUB_URL_ENV];
			delete process.env[CHAT_COMPLETIONS_STUB_URL_ENV];
			killStrayProcesses();
		}
	};
	try {
		await prewarmKiloCli();
	} catch (error) {
		await teardown();
		throw error;
	}
	return teardown;
}
