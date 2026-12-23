/**
 * Reject empty or dash-prefixed commitishes before spawning git so user- or
 * config-supplied values cannot be parsed as command options (e.g. `--all`,
 * `--upload-pack=…`) on git versions before `--end-of-options` (2.24+).
 */
export function assertValidCommitish(value: string, label = "commitish"): void {
	if (value.length === 0 || value.startsWith("-")) {
		throw new Error(`Invalid ${label}: "${value}" must be non-empty and not start with "-".`);
	}
}
