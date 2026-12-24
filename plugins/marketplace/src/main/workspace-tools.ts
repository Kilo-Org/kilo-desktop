import { access } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import type { MarketplaceSnapshot, MarketplaceTarget, WorkspaceTool } from "../contracts/schemas";

const runtimeSkillsSchema = z.array(
	z.object({ name: z.string().min(1), description: z.string().nullish(), location: z.string() }),
);
const runtimeCommandsSchema = z.array(
	z.object({
		name: z.string().min(1),
		description: z.string().nullish(),
		/** Newer Kilo servers say where a command comes from; MCP prompts and skills are listed elsewhere. */
		source: z.string().nullish(),
	}),
);

/** Where a workspace keeps its own commands, as the Kilo CLI reads them. */
const COMMAND_FOLDERS = [
	".kilo/command",
	".kilo/commands",
	".opencode/command",
	".opencode/commands",
];

export interface WorkspaceInventory {
	readonly skills: z.infer<typeof runtimeSkillsSchema>;
	readonly commands: z.infer<typeof runtimeCommandsSchema>;
}

/** Reads Kilo's skills and commands for the workspace's directory (`/skill`, `/command`). */
export async function readWorkspaceInventory(
	get: (pathname: string) => Promise<unknown>,
): Promise<WorkspaceInventory> {
	const [skills, commands] = await Promise.all([get("/skill"), get("/command")]);
	return {
		skills: runtimeSkillsSchema.parse(skills),
		commands: runtimeCommandsSchema
			.parse(commands)
			.filter((command) => command.source !== "mcp" && command.source !== "skill"),
	};
}

const inside = (folder: string, file: string) => {
	const relative = path.relative(folder, file);
	return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
};
const toPosix = (file: string) => file.split(path.sep).join("/");

async function commandFile(folder: string, name: string): Promise<string | null> {
	for (const candidate of COMMAND_FOLDERS) {
		const file = path.join(folder, candidate, `${name}.md`);
		try {
			await access(file);
			return file;
		} catch {
			// Not in this folder.
		}
	}
	return null;
}

/**
 * The tools one workspace has: the App library's (installed for every
 * workspace, or configured globally) and its own (installed into it, or
 * found in its folder). Installs in other workspaces are left out, as are
 * agents (workspace settings has an Agents page) and Kilo's built-in skills.
 */
export async function workspaceToolsFrom(
	target: MarketplaceTarget,
	snapshot: MarketplaceSnapshot,
	inventory: WorkspaceInventory,
	nameOf: (id: string) => string,
): Promise<WorkspaceTool[]> {
	const tools = new Map<string, WorkspaceTool>();
	const add = (tool: WorkspaceTool) => {
		const key = `${tool.type}:${tool.id}`;
		const known = tools.get(key);
		// A workspace's own copy wins over the App library's: it's the one Kilo uses here.
		if (!known || (known.origin === "app" && tool.origin === "workspace")) tools.set(key, tool);
	};
	const catalogEntry = (type: string, id: string) =>
		snapshot.items.find((item) => item.type === type && item.id === id);

	for (const entry of snapshot.installed) {
		if (entry.type === "agent") continue;
		const own = entry.scope === "workspace" && entry.workspaceId === target.id;
		if (entry.scope !== "global" && !own) continue;
		if (entry.type === "skill") continue; // Skills are placed by where Kilo found them, below.
		const item = catalogEntry(entry.type, entry.id);
		add({
			type: "mcp",
			id: entry.id,
			name: entry.name ?? item?.name ?? nameOf(entry.id),
			description: entry.description ?? item?.description ?? "",
			origin: own ? "workspace" : "app",
			removable: own,
		});
	}
	for (const entry of snapshot.included) {
		if (entry.type !== "mcp") continue;
		add({
			type: "mcp",
			id: entry.id,
			name: entry.name,
			description: entry.description,
			origin: "app",
			removable: false,
		});
	}
	for (const id of Object.keys(snapshot.mcpStatuses)) {
		if (!tools.has(`mcp:${id}`)) {
			add({ type: "mcp", id, name: nameOf(id), description: "", origin: "app", removable: false });
		}
	}
	for (const [key, tool] of tools) {
		const status = snapshot.mcpStatuses[tool.id];
		if (status) tools.set(key, { ...tool, status });
	}

	const workspaceInstalls = new Set(
		snapshot.installed
			.filter((entry) => entry.scope === "workspace" && entry.workspaceId === target.id)
			.map((entry) => `${entry.type}:${entry.id}`),
	);
	for (const skill of inventory.skills) {
		if (skill.location === "builtin") continue;
		const own = inside(target.directory, skill.location);
		const item = catalogEntry("skill", skill.name);
		add({
			type: "skill",
			id: skill.name,
			name: skill.name,
			description: skill.description ?? item?.description ?? "",
			origin: own ? "workspace" : "app",
			removable: own && workspaceInstalls.has(`skill:${skill.name}`),
			...(own
				? { detail: toPosix(path.relative(target.directory, path.dirname(skill.location))) }
				: {}),
		});
	}

	// Kilo also offers every skill as a slash command; it is already listed as a skill.
	const skillNames = new Set(inventory.skills.map((skill) => skill.name));
	const commands = inventory.commands.filter((command) => !skillNames.has(command.name));
	const commandFiles = await Promise.all(
		commands.map((command) => commandFile(target.directory, command.name)),
	);
	for (const [index, command] of commands.entries()) {
		const file = commandFiles[index];
		add({
			type: "command",
			id: command.name,
			name: `/${command.name}`,
			description: command.description ?? "",
			origin: file ? "workspace" : "app",
			removable: false,
			...(file ? { detail: toPosix(path.relative(target.directory, file)) } : {}),
		});
	}

	return [...tools.values()];
}
