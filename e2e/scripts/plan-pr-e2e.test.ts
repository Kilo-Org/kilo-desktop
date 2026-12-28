import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { planPrE2e } from "./plan-pr-e2e.ts";
import { EVERYTHING, selectPrE2eGrep } from "./select-pr-e2e.ts";

const noOwnSpecs = () => false;
const select = (...paths: string[]) => selectPrE2eGrep(paths, noOwnSpecs);

describe("selectPrE2eGrep", () => {
	it("runs nothing for changes that cannot affect the packaged app", () => {
		assert.equal(
			select(
				"docs/TESTING.md",
				"apps/desktop/release-highlights/1.0.0.md",
				"apps/desktop/config/packaging-dependencies.test.ts",
				"plugins/chat/src/web/thread.browser.test.tsx",
				".github/workflows/build.yml",
				".github/actions/setup-node-pnpm/action.yml",
				"scripts/test-durations/e2e.json",
			),
			"",
		);
	});

	it("runs a plugin's areas without the cross-area smoke suite", () => {
		const grep = select("plugins/git/src/main/repo.ts");
		assert.match(grep, /specs\[\\\\\/\]git/);
		assert.doesNotMatch(grep, /@smoke/);
	});

	it("also runs a plugin's own e2e specs when it ships some", () => {
		const changed = ["plugins/marketplace/src/main/entry.ts"];

		const withOwn = selectPrE2eGrep(changed, (id) => id === "marketplace");

		assert.ok(
			withOwn.split("|").some((pattern) => pattern.startsWith("plugins")),
			withOwn,
		);
		assert.ok(!selectPrE2eGrep(changed, noOwnSpecs).includes("plugins"));
	});

	it("runs the account-surface spec for the plugins whose gates it drives", () => {
		for (const changed of [
			"plugins/notebook/src/web/KiloSignInGate.tsx",
			"plugins/environments/src/web/EnvironmentsPage.tsx",
		]) {
			assert.ok(
				select(changed).includes("uts-auth-signout-and-surfaces"),
				`${changed} should run the account-surface spec: ${select(changed)}`,
			);
		}
	});

	it("runs smoke for shared inputs no plugin owns", () => {
		assert.equal(select("pnpm-lock.yaml"), "@smoke");
		assert.equal(select("packages/vite-plugin-externalize-deps/src/index.ts"), "@smoke");
	});

	for (const harness of [
		".github/workflows/ci.yml",
		".github/actions/run-e2e/action.yml",
		"e2e/global-setup.ts",
		"e2e/playwright.config.ts",
		"e2e/scripts/select-pr-e2e.ts",
		"e2e/vendor/playwright-utils/package.json",
		"e2e/package.json",
		"scripts/shard-plan.mjs",
		"packages/ui/src/components/button.tsx",
		"apps/web/src/kernel/instrument.ts",
		"apps/desktop/forge.config.ts",
	]) {
		it(`runs everything when ${harness} changes`, () => {
			assert.equal(select("docs/x.md", harness), EVERYTHING);
		});
	}
});

describe("selectPrE2eGrep for e2e changes", () => {
	/** Whether the selection runs `spec`, as Playwright matches it on either separator. */
	const runs = (grep: string, spec: string) =>
		new RegExp(grep).test(`${spec} › title`) &&
		new RegExp(grep).test(`${spec.replaceAll("/", "\\")} › title`);

	it("runs only the edited spec", () => {
		const grep = select("e2e/specs/environments/environments-sort.spec.ts");
		assert.ok(runs(grep, "e2e/specs/environments/environments-sort.spec.ts"));
		assert.ok(!runs(grep, "e2e/specs/environments/environments-clone.spec.ts"));
		assert.ok(!runs(grep, "e2e/specs/chat/multi-turn.spec.ts"));
	});

	it("runs every spec that loads an edited page object, through its fixtures", () => {
		const grep = select("e2e/pages/environments/environments-page.ts");
		assert.ok(runs(grep, "e2e/specs/environments/environments-sort.spec.ts"));
		assert.ok(runs(grep, "e2e/specs/environments/environments-clone.spec.ts"));
		assert.ok(!runs(grep, "e2e/specs/terminal/terminal.spec.ts"));
	});

	it("adds the edited specs to the areas a plugin change selects", () => {
		const grep = select(
			"plugins/git/src/main/repo.ts",
			"e2e/specs/environments/environments-sort.spec.ts",
		);
		assert.ok(runs(grep, "e2e/specs/git/worktrees.spec.ts"));
		assert.ok(runs(grep, "e2e/specs/environments/environments-sort.spec.ts"));
	});

	it("runs everything for a helper the global setup loads", () => {
		assert.equal(select("e2e/utils/chat-completions-stub.ts"), EVERYTHING);
	});

	it("runs everything when it cannot tell who loads the file", () => {
		assert.equal(select("e2e/pages/deleted-page.ts"), EVERYTHING);
		assert.equal(select("e2e/testdata/chat/files/sample-photo.png"), EVERYTHING);
	});
});

describe("selectPrE2eGrep for app manifests", () => {
	it("runs smoke for a dependency bump, like the lockfile it comes with", () => {
		assert.equal(select("apps/desktop/package.json", "pnpm-lock.yaml"), "@smoke");
	});

	it("still runs everything when app code changes with it", () => {
		assert.equal(select("apps/web/package.json", "apps/web/src/main.tsx"), EVERYTHING);
	});
});

describe("planPrE2e", () => {
	const files = ["e2e/specs/a.spec.ts", "e2e/specs/b.spec.ts", "e2e/specs/new.spec.ts"];
	const durations = {
		"e2e/specs/a.spec.ts": { "A › smoke @smoke": 100, "A › deep": 500 },
		"e2e/specs/b.spec.ts": { "B › works": 50 },
	};

	it("plans no shards for an empty selection", () => {
		assert.deepEqual(planPrE2e("", files, durations), { grep: "", estimate: 0, total: 0 });
	});

	it("sizes shards by the selection's recorded time, counting unrecorded specs at the median", () => {
		const plan = planPrE2e(EVERYTHING, files, durations);
		assert.equal(plan.estimate, 600 + 50 + 600);
		assert.equal(plan.total, 10);
	});

	it("uses one shard for a small selection", () => {
		assert.equal(planPrE2e("e2e[\\\\/]specs[\\\\/]b", files, durations).total, 1);
	});

	it("keeps a shard to about 35 s of tests, so a mid-sized selection spreads out", () => {
		const midSized = { "e2e/specs/a.spec.ts": { "A › works": 300 } };
		assert.equal(planPrE2e(EVERYTHING, ["e2e/specs/a.spec.ts"], midSized).total, 4);
	});

	it("leaves an unrecorded spec out of the estimate unless the selection can run it", () => {
		assert.equal(planPrE2e("e2e[\\\\/]specs[\\\\/]b", files, durations).estimate, 50);
		assert.equal(planPrE2e("@smoke", files, durations).estimate, 100 + 100);
	});

	it("falls back to three shards without recorded durations", () => {
		assert.equal(planPrE2e(EVERYTHING, files, undefined).total, 3);
	});
});
