import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type {
	CondaEnv,
	JobProgressEvent,
	WorkspaceConda,
} from "@kilo-desktop/plugin-environments/contracts";

import type { NotebookEnvHandoverState } from "../../contracts/index.js";
import {
	WorkspaceCondaCoordinator,
	type WorkspaceCondaCoordinatorOptions,
} from "./workspace-conda-coordinator";
import { hostManagedEnvName } from "./workspace-environment";

const NOTEBOOK_ID = "2c7f2b1e-7e0a-4c1f-9d57-6a8b2f0c9e11";
const OTHER_NOTEBOOK_ID = "7b0d0d29-91d4-4b5f-9f3c-2b0e3f4a5c6d";

type ProgressListener = (event: JobProgressEvent) => void;

interface Harness {
	readonly coordinator: WorkspaceCondaCoordinator;
	readonly states: Map<string, NotebookEnvHandoverState>;
	readonly kernelStarts: string[];
	readonly methods: {
		channelSummary: ReturnType<typeof vi.fn>;
		listEnvironments: ReturnType<typeof vi.fn>;
		listPackages: ReturnType<typeof vi.fn>;
		createWorkspaceEnv: ReturnType<typeof vi.fn>;
		buildFromEnvironmentYml: ReturnType<typeof vi.fn>;
		installIntoTarget: ReturnType<typeof vi.fn>;
		addChannel: ReturnType<typeof vi.fn>;
		cancelJob: ReturnType<typeof vi.fn>;
	};
	emit(event: JobProgressEvent): void;
}

function harness(options: {
	readonly home: string;
	readonly methods?: Partial<Harness["methods"]>;
	readonly withoutConda?: boolean;
}): Harness {
	const states = new Map<string, NotebookEnvHandoverState>();
	const kernelStarts: string[] = [];
	const listeners = new Set<ProgressListener>();
	const methods = {
		channelSummary: vi.fn(async () => ({
			available: true,
			channels: ["defaults"],
			channelPolicies: { channels: [] },
			envsDirs: ["/opt/conda/envs"],
		})),
		listEnvironments: vi.fn(async (): Promise<CondaEnv[]> => []),
		listPackages: vi.fn(async () => ({ envName: "demo", packages: [] })),
		createWorkspaceEnv: vi.fn(async (input: { name: string }) => ({
			jobId: "job-create",
			environment: { name: input.name, prefix: `/opt/conda/envs/${input.name}` },
		})),
		buildFromEnvironmentYml: vi.fn(async () => ({
			jobId: "job-build",
			environment: { name: "proj", prefix: "/opt/conda/envs/proj" },
		})),
		installIntoTarget: vi.fn(async () => ({
			jobId: "job-install",
			envName: "demo",
			installed: [],
		})),
		addChannel: vi.fn(async () => ["defaults"]),
		cancelJob: vi.fn(async ({ jobId }: { jobId: string }) => ({ jobId, cancelled: true })),
		...options.methods,
	};
	const handle = {
		methods,
		on: (_event: string, listener: ProgressListener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	} as unknown as DomainObjectHandle<typeof WorkspaceConda>;
	const coordinatorOptions: WorkspaceCondaCoordinatorOptions = {
		workspaceConda: () => (options.withoutConda ? null : handle),
		homeDirectory: options.home,
		getState: (notebookId) => states.get(notebookId),
		onStateChange: (notebookId, state) => void states.set(notebookId, state),
		triggerKernelStart: (notebookId) => {
			kernelStarts.push(notebookId);
			return true;
		},
	};
	return {
		coordinator: new WorkspaceCondaCoordinator(coordinatorOptions),
		states,
		kernelStarts,
		methods,
		emit: (event) => {
			for (const listener of listeners) listener(event);
		},
	};
}

function progress(
	jobId: string,
	status: "running" | "succeeded" | "failed",
	message?: string,
): JobProgressEvent {
	const envelope = { jobId, provider: "conda" as const, kind: "envs.create" as const };
	if (status === "running") return { ...envelope, status, ...(message ? { message } : {}) };
	if (status === "succeeded") return { ...envelope, status };
	return {
		...envelope,
		status,
		error: { code: "SOLVE_FAILED", message: "no solution" },
	};
}

let home: string;
let workspace: string;

beforeEach(async () => {
	home = await mkdtemp(path.join(os.tmpdir(), "notebook-coordinator-"));
	workspace = path.join(home, "projects", "analysis");
	await mkdir(workspace, { recursive: true });
});

afterEach(async () => {
	await rm(home, { recursive: true, force: true });
});

describe("WorkspaceCondaCoordinator", () => {
	it("creates one environment per directory for concurrent notebooks", async () => {
		const h = harness({ home });
		const input = { workingDirectory: workspace, action: "create-default" as const };

		const [first, second] = await Promise.all([
			h.coordinator.setupEnvironment({ ...input, notebookId: NOTEBOOK_ID }),
			h.coordinator.setupEnvironment({ ...input, notebookId: OTHER_NOTEBOOK_ID }),
		]);

		expect(h.methods.createWorkspaceEnv).toHaveBeenCalledOnce();
		expect(first.status).toBe("ready");
		expect(second.status).toBe("ready");
		expect(h.kernelStarts).toEqual([NOTEBOOK_ID, OTHER_NOTEBOOK_ID]);
	});

	it("reports the running job and its progress, then clears them on success", async () => {
		let finish!: () => void;
		const gate = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const h = harness({
			home,
			methods: {
				createWorkspaceEnv: vi.fn(async (input: { name: string }) => {
					await gate;
					return {
						jobId: "job-create",
						environment: { name: input.name, prefix: `/opt/conda/envs/${input.name}` },
					};
				}),
			},
		});

		const running = h.coordinator.setupEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
			action: "create-default",
		});
		await vi.waitFor(() =>
			expect(h.states.get(NOTEBOOK_ID)).toMatchObject({
				status: "running",
				attemptedAction: "create-default",
			}),
		);

		h.emit(progress("job-1", "running", "Solving environment…"));
		expect(h.states.get(NOTEBOOK_ID)).toMatchObject({
			status: "running",
			progressMessage: "Solving environment…",
			jobId: "job-1",
		});

		finish();
		await running;
		expect(h.states.get(NOTEBOOK_ID)?.status).toBe("ready");
		expect(h.states.get(NOTEBOOK_ID)?.jobId).toBeUndefined();
	});

	it("keeps a dismissed prompt dismissed, including for host setup requests", async () => {
		const h = harness({ home });
		await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		h.coordinator.dismiss(NOTEBOOK_ID);

		const inspected = await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		expect(inspected.status).toBe("dismissed");

		await h.coordinator.handleHostSetupRequest({
			notebookId: NOTEBOOK_ID,
			reason: "CondaEnvYmlMissing",
			workingDirectory: workspace,
		});
		expect(h.states.get(NOTEBOOK_ID)?.status).toBe("dismissed");

		h.coordinator.forget(NOTEBOOK_ID);
		const reopened = await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		expect(reopened.status).toBe("needs-create-default");
	});

	it("cancels the running job and returns to the prompt on JOB_CANCELLED", async () => {
		let reject!: (error: Error) => void;
		const h = harness({
			home,
			methods: {
				createWorkspaceEnv: vi.fn(
					() =>
						new Promise((_resolve, fail) => {
							reject = fail;
						}),
				),
			},
		});

		const running = h.coordinator.setupEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
			action: "create-default",
		});
		await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
		h.emit(progress("job-9", "running"));
		await h.coordinator.cancelEnvironmentSetup({ notebookId: NOTEBOOK_ID, jobId: "job-9" });
		expect(h.methods.cancelJob).toHaveBeenCalledWith({ jobId: "job-9" });

		reject(new Error("JOB_CANCELLED: The operation was cancelled."));
		await running;
		expect(h.states.get(NOTEBOOK_ID)?.status).toBe("needs-create-default");
	});

	it("stays quiet when conda management is unavailable", async () => {
		const h = harness({ home, withoutConda: true });

		const inspected = await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});

		expect(inspected).toEqual({ status: "unavailable", workingDirectory: workspace });
	});

	it("derives and builds an unnamed environment.yml under runtimed's hostManagedEnvName", async () => {
		const ymlPath = path.join(workspace, "environment.yml");
		await writeFile(ymlPath, "dependencies:\n  - python=3.12\n  - pandas\n");
		const expectedName = await hostManagedEnvName(ymlPath);

		let builtEnvs: CondaEnv[] = [];
		const h = harness({
			home,
			methods: {
				listEnvironments: vi.fn(async () => builtEnvs),
				listPackages: vi.fn(async () => ({
					envName: expectedName,
					packages: [{ name: "ipykernel", version: "6.29.0", build: "0", channel: "defaults" }],
				})),
				buildFromEnvironmentYml: vi.fn(async (input: { name?: string }) => {
					const name = input.name ?? "unexpected";
					const env = { name, prefix: `/conda/envs/${name}` };
					builtEnvs = [env];
					return { jobId: "job-build", environment: env };
				}),
			},
		});

		const inspected = await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		expect(inspected).toMatchObject({
			status: "needs-build-yml",
			ymlPath,
			envName: expectedName,
		});

		const built = await h.coordinator.setupEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
			action: "build-yml",
		});
		expect(h.methods.buildFromEnvironmentYml).toHaveBeenCalledWith(
			expect.objectContaining({
				file: ymlPath,
				name: expectedName,
				ensureIpykernel: true,
			}),
		);
		expect(built).toMatchObject({
			status: "ready",
			envName: expectedName,
		});

		const reinspected = await h.coordinator.inspectEnvironment({
			notebookId: NOTEBOOK_ID,
			workingDirectory: workspace,
		});
		expect(reinspected).toMatchObject({
			status: "ready",
			envName: expectedName,
		});
	});

	it("returns accepted=false from handleHostSetupRequest when dismissed or conda is unavailable", async () => {
		const h = harness({ home });
		expect(
			await h.coordinator.handleHostSetupRequest({
				notebookId: NOTEBOOK_ID,
				reason: "HostCondaSetupRequired",
				workingDirectory: workspace,
			}),
		).toBe(true);

		h.coordinator.dismiss(NOTEBOOK_ID);
		expect(
			await h.coordinator.handleHostSetupRequest({
				notebookId: NOTEBOOK_ID,
				reason: "HostCondaSetupRequired",
				workingDirectory: workspace,
			}),
		).toBe(false);

		const unavailable = harness({ home, withoutConda: true });
		expect(
			await unavailable.coordinator.handleHostSetupRequest({
				notebookId: NOTEBOOK_ID,
				reason: "HostCondaSetupRequired",
				workingDirectory: workspace,
			}),
		).toBe(false);
	});
});
