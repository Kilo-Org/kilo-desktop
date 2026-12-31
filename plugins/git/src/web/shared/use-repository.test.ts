import { describe, expect, it, vi } from "vitest";

import { refreshRepository, type RepositoriesHandle } from "./use-repository";

function handle() {
	const answers: (() => void)[] = [];
	const refresh = vi.fn(
		(_input: { directory: string }) => new Promise<void>((resolve) => answers.push(resolve)),
	);
	return {
		repositories: { methods: { refresh } } as unknown as RepositoriesHandle,
		refresh,
		answerAll: () => answers.splice(0).forEach((answer) => answer()),
	};
}

describe("refreshRepository", () => {
	it("asks once for a folder several views show, and again once answered", async () => {
		const { repositories, refresh, answerAll } = handle();

		refreshRepository(repositories, "/app");
		refreshRepository(repositories, "/app");
		refreshRepository(repositories, "/other");
		expect(refresh.mock.calls).toEqual([[{ directory: "/app" }], [{ directory: "/other" }]]);

		answerAll();
		await vi.waitFor(() => {
			refreshRepository(repositories, "/app");
			expect(refresh).toHaveBeenCalledTimes(3);
		});
	});
});
