import {
	QueryClient,
	QueryClientProvider,
	queryOptions,
	useMutation,
	useQueryClient,
} from "@tanstack/react-query";
import type { ComponentType } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { Repositories } from "../../contracts";
import type { RepositoriesHandle } from "./use-repository";

/** Repository reads too big for the state of `kilo.git/repositories`, cached in a window and keyed `["git", method, {directory}]`. */
export type RepositoryQueryMethod = "branches" | "worktrees";

/** TTL for the worktree list; freshness beyond it comes from refetching on window focus. */
export const WORKTREES_STALE_TIME_MS = 60_000;

export function createGitQueryClient(): QueryClient {
	return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

export function repositoryQueryKey(method: RepositoryQueryMethod, directory?: string) {
	return directory === undefined ? ["git", method] : ["git", method, { directory }];
}

function unavailable(): never {
	throw new Error("Git isn't available.");
}

export function branchesQuery(repositories: RepositoriesHandle | null, directory: string) {
	return queryOptions({
		queryKey: repositoryQueryKey("branches", directory),
		queryFn: () => repositories?.methods.branches({ directory }) ?? unavailable(),
		enabled: repositories !== null && directory !== "",
	});
}

/**
 * The repository's worktrees, keyed by the checkout's directory so every
 * view of the repository shares one entry.
 */
export function worktreesQuery(repositories: RepositoriesHandle | null, directory: string) {
	return queryOptions({
		queryKey: repositoryQueryKey("worktrees", directory),
		queryFn: () => repositories?.methods.worktrees({ directory }) ?? unavailable(),
		enabled: repositories !== null && directory !== "",
		staleTime: WORKTREES_STALE_TIME_MS,
		refetchOnWindowFocus: "always",
	});
}

/** Refetches the cached reads of `methods` for every directory. */
export function invalidateRepositoryQueries(
	queries: QueryClient,
	methods: readonly RepositoryQueryMethod[],
): Promise<void> {
	return Promise.all(
		methods.map((method) => queries.invalidateQueries({ queryKey: repositoryQueryKey(method) })),
	).then(() => undefined);
}

export interface InitRepository {
	readonly isPending: boolean;
	/** Makes `directory` a repository; `onSuccess` runs after the cached reads are refreshed. */
	init(directory: string, onSuccess?: () => void): void;
}

/** `Repositories.init`, refreshing the cached reads; failures toast. */
export function useInitRepository(): InitRepository {
	const repositories = useDomainObject(Repositories);
	const queries = useQueryClient();
	const mutation = useMutation({
		mutationFn: (directory: string) => repositories?.methods.init({ directory }) ?? unavailable(),
		onSuccess: () => invalidateRepositoryQueries(queries, ["branches"]),
	});
	return {
		isPending: mutation.isPending,
		// Not `mutate`'s callbacks: a button shown only outside a repository is gone by then, and they with it.
		init: (directory, onSuccess) =>
			void mutation.mutateAsync(directory).then(onSuccess, (error: unknown) =>
				toast.error("Could not initialize git", {
					description: error instanceof Error ? error.message : "Unknown git error.",
				}),
			),
	};
}

/** Renders `Component` over the window's repository cache. */
export function withRepositoryQueries<TProps extends object>(
	queries: QueryClient,
	Component: ComponentType<TProps>,
): ComponentType<TProps> {
	return Object.assign(
		(props: TProps) => (
			<RepositoryQueriesBoundary queries={queries} component={Component} componentProps={props} />
		),
		{ displayName: `WithRepositoryQueries(${Component.displayName ?? Component.name})` },
	);
}

function RepositoryQueriesBoundary<TProps extends object>({
	queries,
	component: Component,
	componentProps,
}: {
	readonly queries: QueryClient;
	readonly component: ComponentType<TProps>;
	readonly componentProps: TProps;
}) {
	return (
		<QueryClientProvider client={queries}>
			<Component {...componentProps} />
		</QueryClientProvider>
	);
}
