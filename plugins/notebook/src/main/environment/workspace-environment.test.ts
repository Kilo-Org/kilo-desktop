import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	findProjectFile,
	inspectWorkspaceEnvironment,
	linkWorkspaceEnvironmentFile,
	parseEnvironmentYml,
	pickUniqueEnvName,
	suggestWorkspaceEnvName,
	WorkspaceEnvironment,
} from "./workspace-environment";

const NOTEBOOK_ID = "2c7f2b1e-7e0a-4c1f-9d57-6a8b2f0c9e11";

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

function preparer(autoCreateEnvironmentFile = true) {
	const prepared = new Set<string>();
	const environment = new WorkspaceEnvironment({
		settings: () => ({ autoCreateEnvironmentFile }),
		state: {
			isPrepared: (id) => prepared.has(id),
			markPrepared: (id) => void prepared.add(id),
		},
		homeDirectory: home,
	});
	return { environment, prepared };
}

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

describe("WorkspaceEnvironment (inspect-only)", () => {
	it("never writes environment.yml eagerly when preparing a clean workspace", async () => {
		const { environment } = preparer();
		const result = await environment.prepare({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		expect(result).toEqual({ outcome: "skipped" });
		await expect(readFile(path.join(workspace, "environment.yml"))).rejects.toThrow();
	});

	it("reports an unusable workspace instead of throwing", async () => {
		const { environment } = preparer();

		expect(
			await environment.prepare({
				notebookId: NOTEBOOK_ID,
				workingDirectory: path.join(workspace, "missing"),
			}),
		).toMatchObject({ outcome: "failed" });
		expect(
			await environment.prepare({ notebookId: NOTEBOOK_ID, workingDirectory: "relative/dir" }),
		).toMatchObject({ outcome: "failed" });
	});
});
