import { describe, expect, it } from "vitest";

import { commandWritesFiles } from "./command-writes-files";

describe("commandWritesFiles", () => {
	it.each([
		'echo "hello" > kilo.txt',
		"printf hi >> notes.txt",
		'Write /projects/app/ask5.txt "hi there"',
		"touch a.txt",
		"cd src && mkdir lib",
		"sed -i '' s/a/b/ a.ts",
		"cat <<EOF > a.txt\nhello\nEOF",
	])("is true for %j", (command) => {
		expect(commandWritesFiles(command)).toBe(true);
	});

	it.each([
		"git log --oneline -8",
		"ls -la /tmp 2>/dev/null; which mise 2>&1",
		"time git status >/dev/null",
		'grep "a > b" src/app.ts',
		"python3 - <<'EOF'\nif 2 > 1: print('x')\nEOF",
		"sed -n 1,20p a.ts",
	])("is false for %j", (command) => {
		expect(commandWritesFiles(command)).toBe(false);
	});
});
