/**
 * System-prompt section every chat carries: look for a tool before saying it
 * is missing, and claim only work this turn did. Kept short and literal so
 * small local models follow it too.
 */
export const VERIFY_BEFORE_CLAIMING_SYSTEM_PROMPT = [
	"## Checking before you claim",
	"Before you say a tool, interpreter or dependency is missing, read the project's README and setup files (e.g. pyproject.toml, environment.yml, package.json) and try to locate it.",
	"Never say work is done or tests pass unless you made the edits and ran the commands in this turn. If you cannot use tools, say so.",
].join("\n");
