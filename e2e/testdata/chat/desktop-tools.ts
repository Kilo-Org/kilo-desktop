/**
 * The Desktop agent tools spec's exchange with the chat-completions stub: for
 * `promptMarker` the stub runs a Code Mode script (Kilo's `execute` tool) that
 * calls kilo.chat's `html_render` (`tools.desktop.chat_html_render`), then
 * replies once the script's result is in. The tool only says the page was
 * shown when Kilo told kilo.core's gateway which chat called it (the
 * caller-context plugin).
 */
export const desktopToolsData = {
	promptMarker: "DESKTOP-TOOLS-7c41",
	prompt: "Show the probe page DESKTOP-TOOLS-7c41.",
	reply: "The probe page is above.",
	/** Code Mode's tool: Desktop's tools are called from scripts run in it. */
	toolName: "execute",
	/** The name Kilo would offer the tool by outside Code Mode. */
	directToolName: "desktop_chat_html_render",
	pageTitle: "Desktop tools probe",
	/** `html_render`'s answer to a call from a Kilo chat. */
	renderedResult: "The page is shown to the user above your reply.",
} as const;

export const desktopToolsStubReplies: Record<string, string> = {
	[desktopToolsData.promptMarker]: desktopToolsData.reply,
};

export const desktopToolsStubToolCalls = {
	[desktopToolsData.promptMarker]: {
		name: desktopToolsData.toolName,
		arguments: {
			code: `return await tools.desktop.chat_html_render(${JSON.stringify({
				title: desktopToolsData.pageTitle,
				html: "<p>probe</p>",
			})})`,
		},
	},
};
