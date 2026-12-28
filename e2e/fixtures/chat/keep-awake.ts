import { KeepAwakePage } from "../../pages/chat/keep-awake-page.js";
import { test as chatTest } from "../chat.js";

export const test = chatTest.extend<{ keepAwakePage: KeepAwakePage }>({
	appIsolationKey: "chat-keep-awake",
	keepAwakePage: async ({ electronApp, appShellPage }, use) => {
		await use(new KeepAwakePage(electronApp, appShellPage));
	},
});
