/**
 * The side menu's edge cases. Titles are unique per scenario and none contains
 * another, because row locators match titles by substring and the tests in a
 * block share one app.
 */
export const sessionEdgeData = {
	literalSearch: {
		/** Read as a regex, `.*` would match every title; read literally, only this one. */
		regexTitle: "Literal dot-star .* [bracket session",
		emojiTitle: "Literal rocket 🚀 session",
		plainTitle: "Literal plain session",
		regexQuery: ".* [",
		emojiQuery: "🚀",
	},
	longWorkspaceName:
		"An exceptionally long workspace name that cannot possibly fit in the side menu filter trigger",
	manyWorkspaces: { count: 50, prefix: "Picker workspace", target: "Picker workspace 49" },
	locationLabel: "Session with a workspace label",
	defaultTitled: { count: 3, title: "New session" },
	archivedHistory: { count: 120, prefix: "Archived history" },
	rapidToggle: { title: "Rapid toggle session", rounds: 3 },
	attention: {
		/** The chat-completions stub answers this prompt with a shell call Kilo asks to approve. */
		approvalMarker: "SIDEMENU-APPROVAL-7c3d",
		prompt: "SIDEMENU-APPROVAL-7c3d run a command that needs approval",
		title: "Session waiting on approval",
		pinned: "Pinned beside an approval",
	},
} as const;

/** Markers whose first reply asks for approval, keeping their chats waiting. */
export const sessionEdgeStubApprovals: readonly string[] = [
	sessionEdgeData.attention.approvalMarker,
];
