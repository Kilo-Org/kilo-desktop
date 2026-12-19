import { describe, expect, it } from "vitest";

import { isUnscopedChatDirectory } from "./chat-directory";

describe("isUnscopedChatDirectory", () => {
	it.each([
		"/Users/me/Library/Application Support/Kilo Desktop/chats/session-Sjuy05",
		"/tmp/app-data/chats/session-1",
		"/tmp/app-data/chats/session-1/",
		"C:\\Users\\me\\AppData\\Roaming\\Kilo Desktop\\chats\\session-AbC123",
	])("recognises %s", (directory) => {
		expect(isUnscopedChatDirectory(directory)).toBe(true);
	});

	it.each([
		"/Users/me/project",
		"/workspaces/app/.kilo/worktrees/kilo-tortoiseshell-band",
		"/Users/me/chats/project",
		"/app-data/chats/session-1/subdir",
	])("does not match %s", (directory) => {
		expect(isUnscopedChatDirectory(directory)).toBe(false);
	});
});
