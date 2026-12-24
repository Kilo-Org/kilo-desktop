import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parse, stringify } from "yaml";

import { KernelError } from "@kilo-desktop/kernel";

/** Where the Kilo CLI reads the user's own agents, in their config folder. */
const AGENT_FOLDERS = ["agent", "agents"];

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

export type AgentFileChanges = Readonly<Record<string, unknown>>;

async function findAgentFile(configDirectory: string, name: string) {
	for (const folder of AGENT_FOLDERS) {
		const file = path.join(configDirectory, folder, `${name}.md`);
		try {
			return { file, contents: await readFile(file, "utf8") };
		} catch {
			// Not in this folder.
		}
	}
	return null;
}

/**
 * Applies changes to one of the user's agent files: front matter keys
 * (`null` removes one; keys not named, including ones the app doesn't know,
 * are kept) and `prompt`, the body. Refuses an agent without its own file
 * (one set in kilo.json, say) rather than create a second definition.
 */
export async function updateAgentFile(
	configDirectory: string,
	name: string,
	changes: AgentFileChanges,
): Promise<void> {
	if (!/^[\w.-]+$/.test(name)) throw new KernelError("VALIDATION", "That isn't an agent name.");
	const found = await findAgentFile(configDirectory, name);
	if (!found) {
		throw new KernelError("NOT_FOUND", `"${name}" has no agent file in your Kilo settings folder.`);
	}
	const match = FRONT_MATTER.exec(found.contents);
	const parsed: unknown = match ? parse(match[1]!) : {};
	const front: Record<string, unknown> =
		parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? { ...(parsed as Record<string, unknown>) }
			: {};
	let body = match ? found.contents.slice(match[0].length) : found.contents;
	for (const [key, value] of Object.entries(changes)) {
		if (value === undefined) continue;
		if (key === "prompt") body = `${String(value).trim()}\n`;
		else if (value === null) delete front[key];
		else if (key === "permission" && typeof value === "object") {
			const current = front.permission;
			const rules = typeof current === "string" ? { "*": current } : current;
			// Kilo uses the last matching rule. Put edited tools after existing wildcards.
			const kept = Object.entries(rules ?? {}).filter(([tool]) => !Object.hasOwn(value, tool));
			front.permission = { ...Object.fromEntries(kept), ...value };
		} else front[key] = value;
	}
	const yaml = Object.keys(front).length > 0 ? stringify(front).trimEnd() : "";
	await writeFile(found.file, `---\n${yaml}${yaml ? "\n" : ""}---\n${body}`);
}
