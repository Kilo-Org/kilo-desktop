import { constants } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import {
	parseEnvironmentsErrorMessage,
	type CondaEnv,
	type WorkspaceConda,
} from "@kilo-desktop/plugin-environments/contracts";

import type { NotebookEnvHandoverState, NotebookEnvSetupAction } from "../../contracts/index.js";
import type { NotebookEnvSetupRequest } from "../runtime/ElectronNotebookHostService.js";
import {
	hostManagedEnvName,
	inspectWorkspaceEnvironment,
	linkWorkspaceEnvironmentFile,
	pickUniqueEnvName,
	type WorkspaceEnvironmentInspection,
} from "./workspace-environment.js";

export interface WorkspaceCondaCoordinatorOptions {
	readonly workspaceConda: () => DomainObjectHandle<typeof WorkspaceConda> | null;
	readonly homeDirectory?: string;
	readonly onStateChange: (notebookId: string, state: NotebookEnvHandoverState) => void;
	readonly getState: (notebookId: string) => NotebookEnvHandoverState | undefined;
	readonly triggerKernelStart: (notebookId: string) => boolean;
}

const DEFAULT_PACKAGES = ["ipykernel"];

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function normalizePrefix(value: string): string {
	const resolved = path.resolve(value);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function pathExists(target: string): Promise<boolean> {
	try {
		await access(target, constants.F_OK);
		return true;
	} catch {
		return false;
	}
}

async function prefixHasPython(prefix: string): Promise<boolean> {
	const python =
		process.platform === "win32"
			? path.join(prefix, "python.exe")
			: path.join(prefix, "bin", "python");
	return pathExists(python);
}

function matchEnvironment(
	environments: readonly CondaEnv[],
	parsed: { readonly name?: string; readonly prefix?: string },
): CondaEnv | undefined {
	if (parsed.prefix) {
		const target = normalizePrefix(parsed.prefix);
		const byPrefix = environments.find((env) => normalizePrefix(env.prefix) === target);
		if (byPrefix) return byPrefix;
	}
	if (parsed.name) {
		return environments.find((env) => env.name === parsed.name);
	}
	return undefined;
}

function hasIpykernelPackage(packages: readonly { readonly name: string }[]): boolean {
	return packages.some((pkg) => pkg.name.toLowerCase() === "ipykernel");
}

function withDefaults(packages: readonly string[] | undefined): readonly string[] {
	const list = packages && packages.length > 0 ? [...packages] : [];
	const hasIpykernel = list.some(
		(spec) =>
			spec
				.trim()
				.toLowerCase()
				.split(/[\s=<>!~]/, 1)[0] === "ipykernel",
	);
	return hasIpykernel ? list : ["ipykernel", ...list];
}

/**
 * Coordinates Kilo Desktop's conda environment handover for Notebook panes.
 *
 * Bridges workspace inspection (`environment.yml` / non-conda markers),
 * `kilo.environments/workspace-conda` (which runs `anaconda-desktop-bridge`),
 * and `ElectronNotebookHostService.triggerKernelStart` so nteract only spawns
 * kernels from ready environments and KD owns all conda builds and policy UI.
 */
export class WorkspaceCondaCoordinator {
	readonly #options: WorkspaceCondaCoordinatorOptions;
	readonly #inFlightByDir = new Map<string, Promise<NotebookEnvHandoverState>>();
	/** Panes whose prompt the person dismissed, until their notebook disconnects. */
	readonly #dismissed = new Set<string>();

	constructor(options: WorkspaceCondaCoordinatorOptions) {
		this.#options = options;
	}

	async inspectEnvironment(input: {
		readonly notebookId: string;
		readonly workingDirectory: string;
	}): Promise<NotebookEnvHandoverState> {
		const { notebookId, workingDirectory } = input;
		const previous = this.#options.getState(notebookId);
		if (previous?.status === "running") return previous;
		if (this.#dismissed.has(notebookId)) {
			const dismissed: NotebookEnvHandoverState = {
				...previous,
				status: "dismissed",
				workingDirectory,
			};
			this.#emit(notebookId, dismissed);
			return dismissed;
		}

		return this.#inspectFresh(notebookId, workingDirectory);
	}

	/** Inspects without the running/dismissed guards: used after a cancelled job. */
	async #inspectFresh(
		notebookId: string,
		workingDirectory: string,
	): Promise<NotebookEnvHandoverState> {
		this.#emit(notebookId, { status: "checking", workingDirectory });
		const inspected = await inspectWorkspaceEnvironment(
			workingDirectory,
			this.#options.homeDirectory,
		);
		const next = await this.#resolveInspectionState(workingDirectory, inspected);
		this.#emit(notebookId, next);
		return next;
	}

	async setupEnvironment(input: {
		readonly notebookId: string;
		readonly workingDirectory: string;
		readonly action: NotebookEnvSetupAction;
		readonly envName?: string;
		readonly packages?: readonly string[];
		readonly channels?: readonly string[];
	}): Promise<NotebookEnvHandoverState> {
		this.#dismissed.delete(input.notebookId);
		const key = normalizePrefix(input.workingDirectory);
		const existing = this.#inFlightByDir.get(key);
		if (existing) {
			const result = await existing;
			this.#emit(input.notebookId, result);
			if (result.status === "ready") {
				this.#options.triggerKernelStart(input.notebookId);
			}
			return result;
		}

		const promise = this.#runSetup(input).finally(() => {
			this.#inFlightByDir.delete(key);
		});
		this.#inFlightByDir.set(key, promise);
		return promise;
	}

	async addDefaultChannel(input: {
		readonly notebookId: string;
		readonly workingDirectory: string;
		readonly channel: string;
	}): Promise<NotebookEnvHandoverState> {
		const conda = this.#options.workspaceConda();
		if (!conda) {
			const unavailable: NotebookEnvHandoverState = {
				status: "unavailable",
				workingDirectory: input.workingDirectory,
			};
			this.#emit(input.notebookId, unavailable);
			return unavailable;
		}
		try {
			await conda.methods.addChannel({ channel: input.channel });
			return await this.inspectEnvironment({
				notebookId: input.notebookId,
				workingDirectory: input.workingDirectory,
			});
		} catch (error) {
			const message = errorMessage(error);
			const next: NotebookEnvHandoverState = {
				...this.#options.getState(input.notebookId),
				status: "error",
				workingDirectory: input.workingDirectory,
				error: message,
			};
			this.#emit(input.notebookId, next);
			return next;
		}
	}

	dismiss(notebookId: string): void {
		this.#dismissed.add(notebookId);
		const current = this.#options.getState(notebookId);
		this.#emit(notebookId, {
			...current,
			status: "dismissed",
		});
	}

	/** Forgets a disconnected notebook's dismissal, so reopening its pane prompts again. */
	forget(notebookId: string): void {
		this.#dismissed.delete(notebookId);
	}

	async cancelEnvironmentSetup(input: {
		readonly notebookId: string;
		readonly jobId: string;
	}): Promise<void> {
		const conda = this.#options.workspaceConda();
		await conda?.methods.cancelJob({ jobId: input.jobId }).catch(() => undefined);
	}

	async handleHostSetupRequest(request: NotebookEnvSetupRequest): Promise<boolean> {
		if (!request.workingDirectory) return false;
		const current = this.#options.getState(request.notebookId);
		if (current?.status === "running") return true;
		// A dismissed prompt stays dismissed: returning false lets nteract restore its
		// own launch error banner instead of leaving the notebook silently stuck.
		if (this.#dismissed.has(request.notebookId)) return false;

		const next = await this.inspectEnvironment({
			notebookId: request.notebookId,
			workingDirectory: request.workingDirectory,
		});
		return (
			next.status !== "unavailable" && next.status !== "non-conda" && next.status !== "dismissed"
		);
	}

	async #resolveInspectionState(
		workingDirectory: string,
		inspected: WorkspaceEnvironmentInspection,
	): Promise<NotebookEnvHandoverState> {
		if (inspected.kind === "invalid") {
			return {
				status: "error",
				workingDirectory,
				error: inspected.reason,
			};
		}
		if (inspected.kind === "non-conda") {
			return {
				status: "non-conda",
				workingDirectory,
				nonCondaPath: inspected.path,
				alternatives: [...inspected.alternatives],
			};
		}

		const conda = this.#options.workspaceConda();
		if (!conda) {
			return { status: "unavailable", workingDirectory };
		}

		let summary;
		let environments: readonly CondaEnv[] = [];
		try {
			[summary, environments] = await Promise.all([
				conda.methods.channelSummary(undefined),
				conda.methods.listEnvironments(undefined).catch(() => [] as CondaEnv[]),
			]);
		} catch (error) {
			return {
				status: "error",
				workingDirectory,
				error: errorMessage(error),
			};
		}

		if (!summary.available) {
			return { status: "unavailable", workingDirectory };
		}

		if (inspected.kind === "conda") {
			const { ymlPath, parsed, alternatives } = inspected;
			const channels = parsed.channels.length > 0 ? parsed.channels : summary.channels;
			const effectiveName = parsed.prefix
				? parsed.name
				: (parsed.name ?? (await hostManagedEnvName(ymlPath)));
			const matched = matchEnvironment(environments, {
				...(effectiveName ? { name: effectiveName } : {}),
				...(parsed.prefix ? { prefix: parsed.prefix } : {}),
			});
			const prefixExists = matched
				? true
				: parsed.prefix
					? await prefixHasPython(parsed.prefix)
					: false;

			if (!prefixExists) {
				if (channels.length === 0) {
					return {
						status: "needs-channel",
						workingDirectory,
						ymlPath,
						...(effectiveName ? { envName: effectiveName } : {}),
						...(parsed.prefix ? { prefix: parsed.prefix } : {}),
						channels: [],
						dependencies: [...parsed.dependencies],
						alternatives: [...alternatives],
					};
				}
				return {
					status: "needs-build-yml",
					workingDirectory,
					ymlPath,
					...(effectiveName ? { envName: effectiveName } : {}),
					...(parsed.prefix ? { prefix: parsed.prefix } : {}),
					channels: [...channels],
					dependencies: [...parsed.dependencies],
					alternatives: [...alternatives],
				};
			}

			const target = matched
				? { prefix: matched.prefix }
				: parsed.prefix
					? { prefix: parsed.prefix }
					: { name: effectiveName! };
			const pkgResult = await conda.methods
				.listPackages(target)
				.catch(() => ({ envName: "", packages: [] }));

			if (!hasIpykernelPackage(pkgResult.packages)) {
				return {
					status: "needs-ipykernel",
					workingDirectory,
					ymlPath,
					...((matched?.name ?? effectiveName) ? { envName: matched?.name ?? effectiveName } : {}),
					...((matched?.prefix ?? parsed.prefix)
						? { prefix: matched?.prefix ?? parsed.prefix }
						: {}),
					channels: [...channels],
					dependencies: [...parsed.dependencies],
					alternatives: [...alternatives],
				};
			}

			return {
				status: "ready",
				workingDirectory,
				ymlPath,
				...((matched?.name ?? effectiveName) ? { envName: matched?.name ?? effectiveName } : {}),
				...((matched?.prefix ?? parsed.prefix) ? { prefix: matched?.prefix ?? parsed.prefix } : {}),
				channels: [...channels],
				dependencies: [...parsed.dependencies],
				alternatives: [...alternatives],
			};
		}

		// kind === "none" → Conda is the default, named env associated with this workspace.
		const existingNames = new Set(environments.map((env) => env.name));
		const envName = pickUniqueEnvName(inspected.suggestedEnvName, existingNames);
		if (summary.channels.length === 0) {
			return {
				status: "needs-channel",
				workingDirectory,
				envName,
				channels: [],
				dependencies: [...DEFAULT_PACKAGES],
			};
		}
		return {
			status: "needs-create-default",
			workingDirectory,
			envName,
			channels: [...summary.channels],
			dependencies: [...DEFAULT_PACKAGES],
		};
	}

	async #runSetup(input: {
		readonly notebookId: string;
		readonly workingDirectory: string;
		readonly action: NotebookEnvSetupAction;
		readonly envName?: string;
		readonly packages?: readonly string[];
		readonly channels?: readonly string[];
	}): Promise<NotebookEnvHandoverState> {
		const conda = this.#options.workspaceConda();
		const previous = this.#options.getState(input.notebookId);
		if (!conda) {
			const unavailable: NotebookEnvHandoverState = {
				...previous,
				status: "unavailable",
				workingDirectory: input.workingDirectory,
				error: undefined,
			};
			this.#emit(input.notebookId, unavailable);
			return unavailable;
		}

		const inspected = await inspectWorkspaceEnvironment(
			input.workingDirectory,
			this.#options.homeDirectory,
		);
		if (inspected.kind === "invalid") {
			const invalid: NotebookEnvHandoverState = {
				status: "error",
				workingDirectory: input.workingDirectory,
				error: inspected.reason,
			};
			this.#emit(input.notebookId, invalid);
			return invalid;
		}

		const initialMessage =
			input.action === "install-ipykernel"
				? "Installing ipykernel…"
				: input.action === "build-yml"
					? "Creating environment from environment.yml…"
					: "Creating workspace conda environment…";

		this.#emit(input.notebookId, {
			...previous,
			status: "running",
			workingDirectory: input.workingDirectory,
			progressMessage: initialMessage,
			attemptedAction: input.action,
			jobId: undefined,
			error: undefined,
		});

		const stopProgress = conda.on("job-progress", (event) => {
			const current = this.#options.getState(input.notebookId);
			if (current?.status !== "running") return;
			if (event.status === "running") {
				this.#emit(input.notebookId, {
					...current,
					jobId: event.jobId,
					...(event.message ? { progressMessage: event.message } : {}),
				});
			}
		});

		try {
			if (input.action === "create-default") {
				const environments = await conda.methods
					.listEnvironments(undefined)
					.catch(() => [] as CondaEnv[]);
				const existingNames = new Set(environments.map((env) => env.name));
				const envName =
					input.envName ??
					previous?.envName ??
					pickUniqueEnvName(
						inspected.kind === "none" ? inspected.suggestedEnvName : "kilo-notebook",
						existingNames,
					);
				const packages = withDefaults(input.packages);
				const channels =
					input.channels && input.channels.length > 0
						? input.channels
						: previous?.channels && previous.channels.length > 0
							? previous.channels
							: undefined;
				const { environment } = await conda.methods.createWorkspaceEnv({
					name: envName,
					packages: [...packages],
					...(channels ? { channels: [...channels] } : {}),
				});
				const linked = await linkWorkspaceEnvironmentFile({
					directory: input.workingDirectory,
					envName: environment.name,
					...(channels ? { channels } : {}),
					packages,
				});
				const ready: NotebookEnvHandoverState = {
					status: "ready",
					workingDirectory: input.workingDirectory,
					ymlPath: linked.path,
					envName: environment.name,
					prefix: environment.prefix,
					...(channels ? { channels: [...channels] } : {}),
					dependencies: [...packages],
				};
				this.#emit(input.notebookId, ready);
				this.#options.triggerKernelStart(input.notebookId);
				return ready;
			}

			if (input.action === "build-yml") {
				if (inspected.kind !== "conda") {
					const missing: NotebookEnvHandoverState = {
						status: "error",
						workingDirectory: input.workingDirectory,
						error: "No environment.yml was found in this workspace.",
					};
					this.#emit(input.notebookId, missing);
					return missing;
				}
				const channels =
					input.channels && input.channels.length > 0
						? input.channels
						: inspected.parsed.channels.length > 0
							? inspected.parsed.channels
							: previous?.channels;
				const buildName = inspected.parsed.prefix
					? undefined
					: (inspected.parsed.name ??
						input.envName ??
						previous?.envName ??
						(await hostManagedEnvName(inspected.ymlPath)));
				const { environment } = await conda.methods.buildFromEnvironmentYml({
					file: inspected.ymlPath,
					...(buildName ? { name: buildName } : {}),
					...(inspected.parsed.prefix ? { prefix: inspected.parsed.prefix } : {}),
					ensureIpykernel: true,
					...(channels && channels.length > 0 ? { channels: [...channels] } : {}),
				});
				const ready: NotebookEnvHandoverState = {
					status: "ready",
					workingDirectory: input.workingDirectory,
					ymlPath: inspected.ymlPath,
					envName: environment.name,
					prefix: environment.prefix,
					...(channels ? { channels: [...channels] } : {}),
					dependencies: [...inspected.parsed.dependencies],
					alternatives: [...inspected.alternatives],
				};
				this.#emit(input.notebookId, ready);
				this.#options.triggerKernelStart(input.notebookId);
				return ready;
			}

			// action === "install-ipykernel"
			const prefix =
				previous?.prefix ?? (inspected.kind === "conda" ? inspected.parsed.prefix : undefined);
			const name =
				input.envName ??
				previous?.envName ??
				(inspected.kind === "conda"
					? (inspected.parsed.name ??
						(!inspected.parsed.prefix ? await hostManagedEnvName(inspected.ymlPath) : undefined))
					: undefined);
			const channels =
				input.channels && input.channels.length > 0
					? input.channels
					: previous?.channels && previous.channels.length > 0
						? previous.channels
						: undefined;
			if (!prefix && !name) {
				const missingTarget: NotebookEnvHandoverState = {
					status: "error",
					workingDirectory: input.workingDirectory,
					error: "Could not determine the conda environment to install ipykernel into.",
				};
				this.#emit(input.notebookId, missingTarget);
				return missingTarget;
			}
			await conda.methods.installIntoTarget({
				...(prefix ? { prefix } : { name }),
				packages: ["ipykernel"],
				...(channels ? { channels: [...channels] } : {}),
			});
			const ready: NotebookEnvHandoverState = {
				...previous,
				status: "ready",
				workingDirectory: input.workingDirectory,
				...(name ? { envName: name } : {}),
				...(prefix ? { prefix } : {}),
				progressMessage: undefined,
				error: undefined,
			};
			this.#emit(input.notebookId, ready);
			this.#options.triggerKernelStart(input.notebookId);
			return ready;
		} catch (error) {
			const message = errorMessage(error);
			const parsed = parseEnvironmentsErrorMessage(message);
			if (parsed?.code === "JOB_CANCELLED") {
				return this.#inspectFresh(input.notebookId, input.workingDirectory);
			}
			if (parsed?.code === "NO_CHANNELS_CONFIGURED") {
				const needsChannel: NotebookEnvHandoverState = {
					...previous,
					status: "needs-channel",
					workingDirectory: input.workingDirectory,
					error: message,
					progressMessage: undefined,
					jobId: undefined,
					attemptedAction: input.action,
				};
				this.#emit(input.notebookId, needsChannel);
				return needsChannel;
			}
			const failed: NotebookEnvHandoverState = {
				...previous,
				status: "error",
				workingDirectory: input.workingDirectory,
				error: message,
				progressMessage: undefined,
				jobId: undefined,
				attemptedAction: input.action,
			};
			this.#emit(input.notebookId, failed);
			return failed;
		} finally {
			stopProgress();
		}
	}

	#emit(notebookId: string, state: NotebookEnvHandoverState): void {
		this.#options.onStateChange(notebookId, state);
	}
}
