const HEREDOC_BODY = /(<<-?\s*["']?(\w+)["']?[^\n]*)\n[\s\S]*?\n\s*\2\b/g;
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;

/** `> file` and `>> file`, but not `2>&1`, `>/dev/null`, `=>` or `->`. */
const REDIRECTS_TO_FILE = /(?<![=\-<>])>{1,2}(?!>)\s*(?![&>\s]|\/dev\/null)/;

/** `write` is here because small models run Kilo's Write tool as a shell command. */
const RUNS_FILE_COMMAND =
	/(?:^|[;&|(\n])\s*(?:sudo\s+)?(?:(?:touch|mkdir|rm|rmdir|mv|cp|ln|tee|truncate|write)\s|sed\s+(?:-\w+\s+)*-i)/i;

/**
 * True when a shell command looks meant to create, change or delete files.
 * Quoted text and heredoc bodies are ignored: a `>` there is data or code.
 */
export function commandWritesFiles(command: string): boolean {
	const shell = command.replaceAll(HEREDOC_BODY, "$1").replaceAll(QUOTED, "''");
	return REDIRECTS_TO_FILE.test(shell) || RUNS_FILE_COMMAND.test(shell);
}
