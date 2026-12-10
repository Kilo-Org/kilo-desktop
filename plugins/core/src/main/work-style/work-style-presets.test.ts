import { describe, expect, it } from "vitest";

import {
	conflictingPermissionKeys,
	planWorkStylePatch,
	REVIEW_FIRST_PERMISSION,
	type PermissionConfig,
} from "./work-style-presets";
import { evaluateShell } from "./test-shell-permission";
import { mergePermission as applyKiloMerge } from "./test-work-style-client";

const MACHINE_RULES: PermissionConfig = {
	bash: "allow",
	read: { "*": "allow", "secrets/*": "deny" },
	external_directory: { "/Users/me/*": "allow", "/tmp/*": "allow" },
	atlassian_searchJiraIssuesUsingJql: { "*": "allow" },
};

// The commands the pre-guard review-first `bash` table allowed outright.
const LEGACY_READERS = [
	"cat",
	"head",
	"tail",
	"less",
	"ls",
	"tree",
	"pwd",
	"echo",
	"wc",
	"which",
	"type",
	"file",
	"diff",
	"du",
	"df",
	"date",
	"uname",
	"whoami",
	"printenv",
	"man",
	"grep",
	"rg",
	"ag",
	"uniq",
	"cut",
	"tr",
	"jq",
];

describe("planWorkStylePatch", () => {
	it("writes the review-first block into a global config with no permission rules", () => {
		const plan = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: undefined,
			applied: null,
		});

		expect(applyKiloMerge({}, plan.patches[0]!.permission)).toEqual(REVIEW_FIRST_PERMISSION);
		expect(plan.patches[0]?.permission).toMatchObject({
			edit: "ask",
			external_directory: "ask",
			read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
			bash: { "*": "ask", "ls *": "allow", "*>*": "ask" },
		});
		expect(plan.applied).not.toBeNull();
	});

	it("overrides existing machine rules for every preset key, keeping unrelated tool rules", () => {
		const plan = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: MACHINE_RULES,
			applied: null,
		});

		const after = applyKiloMerge(MACHINE_RULES, plan.patches[0]!.permission);
		expect(after).toEqual({
			...REVIEW_FIRST_PERMISSION,
			atlassian_searchJiraIssuesUsingJql: { "*": "allow" },
		});
		expect(plan.applied?.previous).toMatchObject({
			bash: "allow",
			read: { "*": "allow", "secrets/*": "deny" },
			external_directory: { "/Users/me/*": "allow", "/tmp/*": "allow" },
			edit: undefined,
		});
	});

	it("writes nothing when the preset is already in place, keeping this run's record", () => {
		const applied = { previous: { bash: "allow" as const } };
		const plan = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: structuredClone(REVIEW_FIRST_PERMISSION),
			applied,
		});

		expect(plan).toEqual({ patches: [], applied });
	});

	it("writes nothing for high autonomy, leaving Kilo's defaults in place", () => {
		expect(
			planWorkStylePatch({ style: "autonomous", globalPermission: undefined, applied: null }),
		).toEqual({ patches: [], applied: null });
		expect(
			planWorkStylePatch({ style: "autonomous", globalPermission: MACHINE_RULES, applied: null }),
		).toEqual({ patches: [], applied: null });
	});

	it("restores the replaced machine rules when switching to high autonomy", () => {
		const review = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: MACHINE_RULES,
			applied: null,
		});
		const written = applyKiloMerge(MACHINE_RULES, review.patches[0]!.permission);

		const revert = planWorkStylePatch({
			style: "autonomous",
			globalPermission: written,
			applied: review.applied,
		});

		expect(revert.applied).toBeNull();
		expect(
			revert.patches.reduce((config, patch) => applyKiloMerge(config, patch.permission), written),
		).toEqual(MACHINE_RULES);
	});

	it("removes the block entirely when there were no rules before", () => {
		const review = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: undefined,
			applied: null,
		});
		const written = applyKiloMerge({}, review.patches[0]!.permission);

		const revert = planWorkStylePatch({
			style: "autonomous",
			globalPermission: written,
			applied: review.applied,
		});

		expect(
			revert.patches.reduce((config, patch) => applyKiloMerge(config, patch.permission), written),
		).toEqual({});
	});

	it("does not restore once the written rules have been changed since", () => {
		const review = planWorkStylePatch({
			style: "human-in-the-loop",
			globalPermission: MACHINE_RULES,
			applied: null,
		});
		const changed = {
			...applyKiloMerge(MACHINE_RULES, review.patches[0]!.permission),
			edit: "allow" as const,
		};

		expect(
			planWorkStylePatch({
				style: "autonomous",
				globalPermission: changed,
				applied: review.applied,
			}),
		).toEqual({ patches: [], applied: null });
	});
});

describe("review-first bash rules", () => {
	const bash = REVIEW_FIRST_PERMISSION.bash as Record<string, string>;

	it.each([
		"cat .env",
		"cat ./config/.env.local",
		"head -n5 .env",
		"grep KEY .env",
		"rg -n KEY sub/.env.prod -C2",
		"tr -d , < .env",
		"printenv",
		"printenv API_KEY",
		"diff .env .env.bak",
		// Upstream allows the sample only as a lone operand.
		"grep KEY .env.example",
		"echo hi > out.txt",
		"npm install",
	])("asks before %s", (command) => {
		expect(evaluateShell(bash, command)).toBe("ask");
	});

	it.each([
		"cat .env.example",
		"grep .env.example",
		"cat README.md",
		"rg -n process.env src/",
		"ls -la",
	])("allows %s", (command) => {
		expect(evaluateShell(bash, command)).toBe("allow");
	});

	it.each([
		"type .env",
		"TYPE .\\.env.local",
		"cat .\\.env",
		"ls env:",
		"ls Env:\\",
		"cat env:API_KEY",
		"type env:X",
	])("asks before %s on Windows", (command) => {
		expect(evaluateShell(bash, command, { ignoreCase: true })).toBe("ask");
	});

	it.each(["type .env.example", "type README.md", "ls C:\\src"])(
		"allows %s on Windows",
		(command) => {
			expect(evaluateShell(bash, command, { ignoreCase: true })).toBe("allow");
		},
	);

	it("keeps the catch-all first and the redirect guard last", () => {
		const patterns = Object.keys(bash);
		expect(patterns[0]).toBe("*");
		expect(patterns.at(-1)).toBe("*>*");
	});
});

describe("conflictingPermissionKeys", () => {
	it("reports bash for a config holding the previous, unguarded review-first table", () => {
		const unguarded = {
			"*": "ask" as const,
			...Object.fromEntries(LEGACY_READERS.map((command) => [`${command} *`, "allow" as const])),
			"*>*": "ask" as const,
		};

		expect(
			conflictingPermissionKeys({ ...structuredClone(REVIEW_FIRST_PERMISSION), bash: unguarded }),
		).toEqual(["bash"]);
	});

	it("lists preset keys the global config sets to something else", () => {
		expect(conflictingPermissionKeys(undefined)).toEqual([]);
		expect(conflictingPermissionKeys(structuredClone(REVIEW_FIRST_PERMISSION))).toEqual([]);
		expect(conflictingPermissionKeys(MACHINE_RULES)).toEqual([
			"read",
			"external_directory",
			"bash",
		]);
		expect(conflictingPermissionKeys({ atlassian_searchJiraIssuesUsingJql: "allow" })).toEqual([]);
	});
});
