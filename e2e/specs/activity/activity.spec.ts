import { test } from "../../fixtures/activity.js";
import {
	CUSTOM_MODEL_OPTION_ID,
	CUSTOM_PROVIDER_ID,
} from "../../pages/chat/chat-stub-provider-page.js";

test("Activity opens with every source ready to connect @packaged @smoke", async ({
	appShellPage,
	activityPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await activityPage.open();
	await activityPage.verifyFirstRun();
});

test("a task added by hand is kept, and moves to Done when checked off @smoke", async ({
	appShellPage,
	activityPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await activityPage.open();
	await activityPage.addTask("Plan the offsite");
	await activityPage.completeTask("Plan the offsite");
	await activityPage.openTab("done");
	await activityPage.verifyTaskShown("Plan the offsite");
});

test("a started task runs in the background with the person's context @smoke", async ({
	appShellPage,
	activityPage,
	chatStubProviderPage,
	chatComposerPage,
	chatModelSelectorPage,
}) => {
	const title = "Draft the offsite agenda";
	const context = "ACTIVITY-START-7c1e Keep the afternoon free.";
	await appShellPage.verifyShellIsLoaded();
	await appShellPage.openSettings();
	await chatStubProviderPage.configureStubProvider();
	await appShellPage.leaveSettings();
	await chatComposerPage.openDraft();
	await chatModelSelectorPage.openModelSelector();
	await chatModelSelectorPage.selectCustomProviderRail(CUSTOM_PROVIDER_ID);
	await chatModelSelectorPage.selectModel(CUSTOM_MODEL_OPTION_ID);

	await activityPage.open();
	await activityPage.openTab("active");
	await activityPage.addTask(title);
	await activityPage.startTask(title, context);
	await activityPage.verifyTaskStarted(title);
	await chatStubProviderPage.verifyCapturedPromptContains(context, title);
	await activityPage.verifyTaskStatus(title, "Ready for review");
});
