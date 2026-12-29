import { mkdir } from "node:fs/promises";
import path from "node:path";

import { writeFile as atomicWriteFile } from "atomically";

export const KILO_SMALL_CONTEXT_PLUGIN_FILENAME = "kilo-desktop-small-context.js";

/** The largest context, in tokens, that goes without `EXTRA_TOOLS`. */
const SMALL_CONTEXT_TOKENS = 65_536;

/**
 * Kilo tools a small-context model goes without: scheduling, the agents'
 * shared board and searching past chats. Never add a tool for reading,
 * changing or running code, or one of Desktop's own (conda, notebooks…).
 * `goal` and `goal_report` stay too: a goal can't finish without them.
 */
const EXTRA_TOOLS = [
	"cron_create",
	"cron_list",
	"cron_delete",
	"schedule_wakeup",
	"cancel_wakeup",
	"board_post",
	"board_read",
	"kilo_local_recall",
];

/**
 * Generates the dependency-free Kilo plugin that shortens the opening prompt
 * of models with a small context. Kilo sends every tool's schema with every
 * request; in the desktop app that and its instructions take about half of a
 * 64K context before the person types anything.
 *
 * - It goes by the context in Kilo's config, so it covers the Local Model
 *   Server and custom providers alike. A model without one there (the
 *   gateway's, or an unknown context) keeps every tool.
 * - It turns tools off on the user message, which Kilo reads per request and
 *   before it measures the prompt for compaction. The prompt API's `tools`
 *   would also save permission rules on the chat, and turning a tool back on
 *   for a larger model would then allow it without asking.
 * - `chat.message` runs early enough for Kilo to leave out the board's
 *   instructions as well. Kilo writes some user messages itself, such as the
 *   one that continues after compacting, without that hook, so
 *   `messages.transform` covers those in memory before each request.
 */
export function createKiloSmallContextPluginSource(): string {
	return `const SMALL_CONTEXT_TOKENS = ${String(SMALL_CONTEXT_TOKENS)};
const EXTRAS_OFF = ${JSON.stringify(Object.fromEntries(EXTRA_TOOLS.map((tool) => [tool, false])))};

export const KiloDesktopSmallContext = async () => {
  let providers = {};
  const turnExtrasOff = (message) => {
    if (message.role !== "user" || !message.model) return;
    const { providerID, modelID } = message.model;
    const context = providers[providerID]?.models?.[modelID]?.limit?.context;
    if (!(context > 0 && context <= SMALL_CONTEXT_TOKENS)) return;
    message.tools = { ...EXTRAS_OFF, ...message.tools };
  };
  return {
    config: async (config) => {
      providers = config.provider ?? {};
    },
    "chat.message": async (_input, output) => turnExtrasOff(output.message),
    "experimental.chat.messages.transform": async (_input, output) => {
      for (const { info } of output.messages) turnExtrasOff(info);
    },
  };
};

export default { id: "kilo-desktop-small-context", server: KiloDesktopSmallContext };
`;
}

export async function reconcileKiloSmallContextPlugin(pluginDirectory: string): Promise<void> {
	await mkdir(pluginDirectory, { recursive: true });
	await atomicWriteFile(
		path.join(pluginDirectory, KILO_SMALL_CONTEXT_PLUGIN_FILENAME),
		createKiloSmallContextPluginSource(),
		{ encoding: "utf8" },
	);
}
