import type { PermissionRuleset } from "@kilocode/sdk/v2/client";

/** "What it can do" on the agent form. */
export type AgentAccess = "read-only" | "some-paths" | "full";

export const ACCESS_LABELS: Record<AgentAccess, string> = {
	"read-only": "Read only",
	"some-paths": "Edit some paths",
	full: "Full access",
};

/**
 * The choice as the agent's Kilo permission rules. Read only and Edit some
 * paths still let it run commands after asking, so it can inspect a project
 * (`git diff`, tests) without changing it unasked.
 */
export function permissionFor(access: AgentAccess, paths: readonly string[]) {
	switch (access) {
		case "read-only":
			return { edit: "deny", bash: "ask" };
		case "some-paths":
			return {
				edit: { "*": "deny", ...Object.fromEntries(paths.map((path) => [path, "allow"])) },
				bash: "ask",
			};
		case "full":
			return { edit: "allow", bash: "allow" };
	}
}

/**
 * The choice that matches the rules Kilo lists for an agent (its own on top
 * of Kilo's defaults; later rules win): editing denied everywhere is read
 * only, unless some paths are allowed after that; anything else is full.
 */
export function accessOf(rules: PermissionRuleset): { access: AgentAccess; paths: string[] } {
	const edit = rules.filter((rule) => rule.permission === "edit" || rule.permission === "*");
	const lastEverywhere = edit.findLastIndex((rule) => rule.pattern === "*");
	if (lastEverywhere === -1 || edit[lastEverywhere]!.action !== "deny") {
		return { access: "full", paths: [] };
	}
	const paths = edit
		.slice(lastEverywhere + 1)
		.filter((rule) => rule.permission === "edit" && rule.action === "allow")
		.map((rule) => rule.pattern);
	return paths.length > 0 ? { access: "some-paths", paths } : { access: "read-only", paths: [] };
}

export function parsePaths(text: string): string[] {
	return text
		.split(/[\n,]/)
		.map((path) => path.trim())
		.filter(Boolean);
}
