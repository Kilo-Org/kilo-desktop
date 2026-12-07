import { useQuery } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { bootEnvironmentsHost } from "../../../test/environments-host";
import { useConda } from "../../conda";
import {
	accountCondaQueryOptions,
	useAnacondaAccountKey,
	useRefreshOnAnacondaAccountChange,
} from "./use-anaconda-account-key";

afterEach(cleanup);

async function renderInHost(hook: () => unknown) {
	const host = await bootEnvironmentsHost({ anaconda: { signIn: () => ({ ok: true }) } });
	const view = renderHook(hook, {
		wrapper: ({ children }: { children: ReactNode }) => host.wrap(children),
	});
	return { host, ...view };
}

describe("the Anaconda account key", () => {
	it("follows sign-in and a switch of account", async () => {
		const { host, result } = await renderInHost(() => useAnacondaAccountKey());
		await vi.waitFor(() => expect(result.current).toBe("anonymous"));

		await host.setAnacondaSession({ status: "authenticated", user: { userId: "user-1" } });
		await vi.waitFor(() => expect(result.current).toBe("authenticated:user-1"));

		await host.setAnacondaSession({ status: "authenticated", user: { username: "grace" } });
		await vi.waitFor(() => expect(result.current).toBe("authenticated:grace"));
	});

	it("is null without kilo.anaconda", async () => {
		const host = await bootEnvironmentsHost();
		const { result } = renderHook(() => useAnacondaAccountKey(), {
			wrapper: ({ children }: { children: ReactNode }) => host.wrap(children),
		});

		expect(result.current).toBeNull();
	});
});

describe("useRefreshOnAnacondaAccountChange", () => {
	it("refreshes the account-filtered reads when the account changes, not when it first loads", async () => {
		const { host } = await renderInHost(() => useRefreshOnAnacondaAccountChange());
		const invalidate = vi.spyOn(host.queryClient, "invalidateQueries");
		await host.main.flush();
		expect(invalidate).not.toHaveBeenCalled();

		await host.setAnacondaSession({ status: "authenticated", user: { userId: "user-1" } });

		await vi.waitFor(() =>
			expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual([
				["environments", "findRepodata"],
				["environments", "previewInstall"],
				["environments", "previewUpdate"],
				["environments", "channelPolicies"],
			]),
		);
	});
});

describe("accountCondaQueryOptions", () => {
	it("fetches fresh data after an account change while unmounted, even within staleTime", async () => {
		let currentVersion = "1.0.0";
		const findRepodata = vi.fn(async () => ({
			packages: [
				{
					name: "python",
					version: currentVersion,
					build: 0,
					channel: "defaults",
					summary: "",
					home: "",
					versions: [{ version: currentVersion, size: 100 }],
				},
			],
			truncated: false,
		}));
		const host = await bootEnvironmentsHost({
			anaconda: { signIn: () => ({ ok: true }) },
			handlers: { "conda.repodata.find": findRepodata },
		});
		host.queryClient.setDefaultOptions({ queries: { staleTime: 30_000, retry: false } });
		const wrapper = ({ children }: { children: ReactNode }) => host.wrap(children);
		const usePython = () => {
			const conda = useConda();
			const account = useAnacondaAccountKey();
			return useQuery(
				accountCondaQueryOptions(conda, account, "findRepodata", { names: ["python"] }),
			);
		};

		await host.setAnacondaSession({ status: "authenticated", user: { userId: "user-1" } });
		const first = renderHook(usePython, { wrapper });
		await vi.waitFor(() => expect(first.result.current.data?.packages[0]?.version).toBe("1.0.0"));
		first.unmount();

		// Account changes while the Environments panel is closed (unmounted).
		currentVersion = "2.0.0";
		await host.setAnacondaSession({ status: "authenticated", user: { userId: "user-2" } });

		const second = renderHook(usePython, { wrapper });
		await vi.waitFor(() => expect(second.result.current.data?.packages[0]?.version).toBe("2.0.0"));
	});
});
