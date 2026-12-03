import { ChatComposerPage } from "../../pages/chat/chat-composer-page.js";
import { ChatModelSelectorPage } from "../../pages/chat/chat-model-selector-page.js";
import { ChatStubProviderPage } from "../../pages/chat/chat-stub-provider-page.js";
import { test as sidemenuTest } from "./sidemenu.js";

/**
 * The side menu with a chat that is still working, in an app of its own: the
 * chat-completions stub holds its reply open for the whole test, which would
 * leave a working row in every other side menu spec's list.
 *
 * Signed in, unlike the base side menu fixture, because sending a prompt needs
 * a configured model.
 */
export const test = sidemenuTest.extend<{
	chatStubProviderPage: ChatStubProviderPage;
	chatComposerPage: ChatComposerPage;
	chatModelSelectorPage: ChatModelSelectorPage;
}>({
	appIsolationKey: "sidemenu-working",
	appLaunchEnv: {},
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
