import { KernelError, type DomainObjectMethodImpls } from "@kilo-desktop/kernel";

import {
	environmentsErrorCodeToKernelErrorCode,
	formatEnvironmentsErrorMessage,
	type CondaPackage,
	type WorkspaceConda,
} from "../contracts/index";
import type { JobQueue } from "./job-queue";
import type { CondaBackend } from "./providers/conda/CondaBackend";

export interface WorkspaceCondaServiceOptions {
	readonly backend: CondaBackend;
	readonly queue: JobQueue;
	readonly isAvailable: () => boolean;
	readonly ensureStarted: () => Promise<void>;
	readonly onMutation?: () => void;
}

const IPYKERNEL_SPEC = "ipykernel";

function hasIpykernel(packages: readonly CondaPackage[]): boolean {
	return packages.some((pkg) => pkg.name.toLowerCase() === IPYKERNEL_SPEC);
}

function targetDisplayName(target: {
	name?: string | undefined;
	prefix?: string | undefined;
}): string {
	return target.name ?? target.prefix ?? "";
}

function assertAvailable(isAvailable: () => boolean): void {
	if (!isAvailable()) {
		throw new KernelError(
			environmentsErrorCodeToKernelErrorCode("PROVIDER_NOT_READY"),
			formatEnvironmentsErrorMessage(
				"PROVIDER_NOT_READY",
				"Workspace Conda is unavailable: the conda bridge payload was not found.",
			),
		);
	}
}

export function createWorkspaceCondaService({
	backend,
	queue,
	isAvailable,
	ensureStarted,
	onMutation,
}: WorkspaceCondaServiceOptions): DomainObjectMethodImpls<typeof WorkspaceConda> {
	const runWrite = async <T>(
		kind: "envs.create" | "envs.createFromFile" | "packages.install" | "channels.add",
		run: (ctx: { signal: AbortSignal; onProgress: (message: string) => void }) => Promise<T>,
	): Promise<{ jobId: string; value: T }> => {
		assertAvailable(isAvailable);
		await ensureStarted();
		const { jobId, result } = queue.enqueue({
			providerId: "conda",
			kind,
			run: async (ctx) => {
				const value = await run(ctx);
				onMutation?.();
				return value;
			},
		});
		const value = await result;
		return { jobId, value };
	};

	return {
		channelSummary: async () => {
			if (!isAvailable()) {
				return {
					available: false,
					channels: [],
					channelPolicies: { channels: [] },
					envsDirs: [],
				};
			}
			await ensureStarted();
			const options = await backend.prefixOptions();
			const channelPolicies =
				options.channels.length > 0
					? await backend.channelPolicies(options.channels).catch(() => ({ channels: [] }))
					: { channels: [] };
			return {
				available: true,
				channels: options.channels,
				channelPolicies,
				envsDirs: options.envsDirs,
			};
		},

		listEnvironments: async () => {
			assertAvailable(isAvailable);
			await ensureStarted();
			return backend.list();
		},

		listPackages: async (input) => {
			assertAvailable(isAvailable);
			await ensureStarted();
			const target = input.prefix ? { prefix: input.prefix } : { name: input.name! };
			const packages = await backend.listPackages(target);
			return {
				envName: targetDisplayName(input),
				packages,
			};
		},

		createWorkspaceEnv: async (input) => {
			const packages =
				input.packages && input.packages.length > 0 ? [...input.packages] : [IPYKERNEL_SPEC];
			const { jobId, value: environment } = await runWrite("envs.create", (ctx) => {
				ctx.onProgress(`Creating environment "${input.name}"…`);
				return backend.create(
					{
						name: input.name,
						packages,
						...(input.channels ? { channels: [...input.channels] } : {}),
					},
					ctx,
				);
			});
			return { jobId, environment };
		},

		buildFromEnvironmentYml: async (input) => {
			const { jobId, value: environment } = await runWrite("envs.createFromFile", async (ctx) => {
				ctx.onProgress("Creating environment from environment.yml…");
				const created = await backend.createFromFile(
					{
						file: input.file,
						...(input.name ? { name: input.name } : {}),
						...(input.prefix ? { prefix: input.prefix } : {}),
						...(input.ensureIpykernel ? { extraPackages: [IPYKERNEL_SPEC] } : {}),
						...(input.channels ? { channels: [...input.channels] } : {}),
					},
					ctx,
				);
				if (input.ensureIpykernel) {
					const installed = await backend.listPackages({ prefix: created.prefix }, ctx);
					if (!hasIpykernel(installed)) {
						ctx.onProgress("Installing ipykernel…");
						await backend.install(
							{
								prefix: created.prefix,
								packages: [IPYKERNEL_SPEC],
								...(input.channels ? { channels: [...input.channels] } : {}),
							},
							ctx,
						);
					}
				}
				return created;
			});
			return { jobId, environment };
		},

		installIntoTarget: async (input) => {
			const { jobId, value } = await runWrite("packages.install", (ctx) => {
				ctx.onProgress(`Installing ${input.packages.join(", ")}…`);
				return backend.install(
					{
						...(input.name !== undefined ? { name: input.name } : {}),
						...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
						packages: input.packages,
						...(input.channels !== undefined ? { channels: input.channels } : {}),
					},
					ctx,
				);
			});
			return { ...value, jobId };
		},

		addChannel: async (input) => {
			const { value } = await runWrite("channels.add", (ctx) => backend.addChannel(input, ctx));
			return value;
		},

		cancelJob: async ({ jobId }) => ({
			jobId,
			cancelled: queue.cancel(jobId),
		}),
	};
}
