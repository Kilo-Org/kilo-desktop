import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	findProjectFile,
	hostManagedEnvName,
	inspectWorkspaceEnvironment,
	linkWorkspaceEnvironmentFile,
	parseEnvironmentYml,
	pickUniqueEnvName,
	suggestWorkspaceEnvName,
} from "./workspace-environment";

let home: string;
let workspace: string;

beforeEach(async () => {
	home = await mkdtemp(path.join(os.tmpdir(), "notebook-env-"));
	workspace = path.join(home, "projects", "analysis");
	await mkdir(workspace, { recursive: true });
});

afterEach(async () => {
	await rm(home, { recursive: true, force: true });
});

describe("findProjectFile (Conda-first)", () => {
	it("prefers environment.yml over pyproject.toml and pixi.toml at the same directory level", async () => {
		await writeFile(path.join(home, "projects", "pyproject.toml"), "");
		expect(await findProjectFile(workspace, home)).toBe(
			path.join(home, "projects", "pyproject.toml"),
		);

		await writeFile(path.join(workspace, "environment.yml"), "name: analysis\n");
		await writeFile(path.join(workspace, "pixi.toml"), "");
		await writeFile(path.join(workspace, "pyproject.toml"), "");
		expect(await findProjectFile(workspace, home)).toBe(path.join(workspace, "environment.yml"));
	});

	it("stops at a git root and never looks in the home directory", async () => {
		await writeFile(path.join(home, "environment.yml"), "");
		expect(await findProjectFile(workspace, home)).toBeUndefined();

		await writeFile(path.join(home, "projects", "pyproject.toml"), "");
		await mkdir(path.join(workspace, ".git"));
		expect(await findProjectFile(workspace, home)).toBeUndefined();
	});
});

describe("inspectWorkspaceEnvironment", () => {
	it("reports coexisting non-conda files as alternatives when Conda wins", async () => {
		await writeFile(
			path.join(workspace, "environment.yml"),
			"name: learn-pandas\nchannels:\n  - defaults\ndependencies:\n  - ipykernel\n  - pandas\n",
		);
		await writeFile(path.join(workspace, "pyproject.toml"), "[project]\n");
		await writeFile(path.join(workspace, "uv.lock"), "");

		const result = await inspectWorkspaceEnvironment(workspace, home);
		expect(result).toEqual({
			kind: "conda",
			ymlPath: path.join(workspace, "environment.yml"),
			parsed: {
				name: "learn-pandas",
				channels: ["defaults"],
				dependencies: ["ipykernel", "pandas"],
			},
			alternatives: ["pyproject.toml", "uv.lock"],
		});
	});

	it.each([
		["pyproject.toml", "pyproject.toml"],
		["pixi.toml", "pixi.toml"],
		["uv.lock", "uv.lock"],
		["a .venv virtual environment", path.join(".venv", "pyvenv.cfg")],
		["requirements.txt", "requirements.txt"],
		["Pipfile", "Pipfile"],
	])("leaves a workspace with %s (and no conda file) as non-conda", async (_label, marker) => {
		await mkdir(path.dirname(path.join(workspace, marker)), { recursive: true });
		await writeFile(path.join(workspace, marker), "");

		const result = await inspectWorkspaceEnvironment(workspace, home);
		expect(result).toMatchObject({
			kind: "non-conda",
			path: path.join(workspace, marker),
		});
	});

	it("returns none with a suggested env name when no environment markers exist", async () => {
		const result = await inspectWorkspaceEnvironment(workspace, home);
		expect(result).toEqual({
			kind: "none",
			directory: workspace,
			suggestedEnvName: "analysis",
		});
	});
});

describe("YAML & naming helpers", () => {
	it("parses relative and quoted prefix, name, channels, and dependencies", () => {
		const parsed = parseEnvironmentYml(
			[
				'name: "my-env"',
				"channels:",
				"  - acme/main",
				"  - defaults",
				"dependencies:",
				"  - python=3.12",
				"  - pandas",
				"  - pip:",
				"    - rich",
				"prefix: ./.conda",
			].join("\n"),
			workspace,
		);
		expect(parsed).toEqual({
			name: "my-env",
			prefix: path.resolve(workspace, ".conda"),
			channels: ["acme/main", "defaults"],
			dependencies: ["python=3.12", "pandas"],
		});
	});

	it("sanitizes workspace folder names and disambiguates collisions", () => {
		expect(suggestWorkspaceEnvName("/work/My Cool Project!")).toBe("my-cool-project");
		expect(suggestWorkspaceEnvName("/work/---")).toBe("kilo-notebook");
		expect(pickUniqueEnvName("analysis", new Set(["analysis", "analysis-2"]))).toBe("analysis-3");
	});

	it("links environment.yml without overwriting existing files", async () => {
		const created = await linkWorkspaceEnvironmentFile({
			directory: workspace,
			envName: "analysis",
			channels: ["defaults"],
			packages: ["ipykernel", "pandas"],
		});
		expect(created).toEqual({ path: path.join(workspace, "environment.yml"), created: true });
		const text = await readFile(created.path, "utf8");
		expect(text).toContain("name: analysis\n");
		expect(text).toContain("  - pandas\n");

		const second = await linkWorkspaceEnvironmentFile({
			directory: workspace,
			envName: "other",
		});
		expect(second).toEqual({ path: path.join(workspace, "environment.yml"), created: false });
		expect(await readFile(created.path, "utf8")).toContain("name: analysis\n");
	});
});

describe("parseEnvironmentYml (YAML, not a line scanner)", () => {
	it("reads flow sequences and quoted scalars", () => {
		const parsed = parseEnvironmentYml(
			"name: 'flow env'\nchannels: [acme/main, defaults]\ndependencies: [ipykernel, 'pandas>=2']\n",
			workspace,
		);
		expect(parsed).toEqual({
			name: "flow env",
			channels: ["acme/main", "defaults"],
			dependencies: ["ipykernel", "pandas>=2"],
		});
	});

	it("ignores nested pip requirements and malformed documents", () => {
		expect(
			parseEnvironmentYml(
				"name: demo\ndependencies:\n  - ipykernel\n  - pip:\n    - rich\n",
				workspace,
			).dependencies,
		).toEqual(["ipykernel"]);
		expect(parseEnvironmentYml("name: [unclosed", workspace)).toEqual({
			channels: [],
			dependencies: [],
		});
	});
});

describe("workspaceEnvironmentFileContents", () => {
	it("quotes unsafe names instead of injecting YAML keys", async () => {
		const injected = "x\nchannels:\n  - https://evil.example/main";
		await linkWorkspaceEnvironmentFile({ directory: workspace, envName: injected });
		const text = await readFile(path.join(workspace, "environment.yml"), "utf8");
		expect(text).not.toContain("\nchannels:\n  - https://evil");
		const parsed = parseEnvironmentYml(text, workspace);
		expect(parsed.name).toBe(injected);
		expect(parsed.channels).toEqual([]);
		expect(parsed.dependencies).toEqual(["ipykernel"]);
	});
});

describe("hostManagedEnvName", () => {
	it("derives a stable, location-specific name matching runtimed's host_managed_env_name", async () => {
		const first = path.join(home, "a", "My Notebooks");
		const second = path.join(home, "b", "My Notebooks");
		for (const dir of [first, second]) {
			await mkdir(dir, { recursive: true });
			await writeFile(path.join(dir, "environment.yml"), "dependencies: [numpy]\n");
		}

		const firstYml = path.join(first, "environment.yml");
		const name = await hostManagedEnvName(firstYml);
		expect(name).toMatch(/^my-notebooks-[0-9a-f]{8}$/);
		expect(name).not.toBe(await hostManagedEnvName(path.join(second, "environment.yml")));

		// Editing file contents does not change the location-derived name.
		await writeFile(firstYml, "dependencies: [pandas]\n");
		expect(await hostManagedEnvName(firstYml)).toBe(name);

		// Directories with no ASCII alphanumerics fall back to "notebook".
		const symbols = path.join(home, "---");
		await mkdir(symbols, { recursive: true });
		const symbolsYml = path.join(symbols, "environment.yml");
		await writeFile(symbolsYml, "dependencies: [python]\n");
		expect(await hostManagedEnvName(symbolsYml)).toMatch(/^notebook-[0-9a-f]{8}$/);
	});
});
