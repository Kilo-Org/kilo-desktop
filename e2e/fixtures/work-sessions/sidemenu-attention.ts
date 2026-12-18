import { ChatApprovalSelectorPage } from "../../pages/chat/chat-approval-selector-page.js";
import { ChatComposerPage } from "../../pages/chat/chat-composer-page.js";
import { ChatModelSelectorPage } from "../../pages/chat/chat-model-selector-page.js";
import { ChatStubProviderPage } from "../../pages/chat/chat-stub-provider-page.js";
import { test as sidemenuTest } from "./sidemenu.js";

/**
 * The side menu with a session waiting on approval, in an app of its own: the
 * chat-completions stub answers its prompt with a shell call Kilo asks the
 * user to approve, which would leave a "Needs attention" shelf in every other
 * side menu spec's list.
 *
 * Signed in, unlike the base side menu fixture, because sending a prompt
 * needs a configured model.
 */
export const test = sidemenuTest.extend<{
	chatApprovalSelectorPage: ChatApprovalSelectorPage;
	chatStubProviderPage: ChatStubProviderPage;
	chatComposerPage: ChatComposerPage;
	chatModelSelectorPage: ChatModelSelectorPage;
}>({
	appIsolationKey: "sidemenu-attention",
	appLaunchEnv: {},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	chatApprovalSelectorPage: async ({}, use) => {
		await use(new ChatApprovalSelectorPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	chatStubProviderPage: async ({}, use) => {
		await use(new ChatStubProviderPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	chatComposerPage: async ({}, use) => {
		await use(new ChatComposerPage());
	},
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	chatModelSelectorPage: async ({}, use) => {
		await use(new ChatModelSelectorPage());
	},
});

export const { expect } = test;
