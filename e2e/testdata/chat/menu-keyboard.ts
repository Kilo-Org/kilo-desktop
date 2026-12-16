/**
 * Strings the welcome menu keyboard spec types and asserts on, plus the stub
 * marker it keys the literal-send check by. `/in` narrows the CLI catalog to a
 * single row (`init`), so Enter has a target; `/i` resolves several rows, so
 * ArrowDown can visibly move the highlight.
 */
export const chatMenuKeyboardData = {
	slashQuery: "in",
	slashCommand: "init",
	slashDraft: "/in",
	multiRowQuery: "i",
	commandArgument: "build",
	commandArgumentTyped: " build",
	mentionText: "@welcome-mention",
	midSentenceText: "see /tmp",
	unknownCommand: "/nosuchcommand",
	unknownCommandEmptyLabel: "No matching items",
	unknownMarkerPrefix: "MENU-LITERAL",
} as const;
