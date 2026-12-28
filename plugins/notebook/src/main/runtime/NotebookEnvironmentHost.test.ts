import { describe, expect, it, vi } from "vitest";

import {
	NotebookEnvironmentHost,
	type OpenEnvironmentHostRegistration,
} from "./NotebookEnvironmentHost";

function harness(registration?: OpenEnvironmentHostRegistration) {
	const closed: number[] = [];
	let opened = 0;
	const open: OpenEnvironmentHostRegistration =
		registration ??
		vi.fn(async () => {
			opened += 1;
			const id = opened;
			return {
				close: async () => {
					closed.push(id);
				},
			};
		});
	const host = new NotebookEnvironmentHost({
		socketPath: "/tmp/runtimed.sock",
		openRegistration: open,
	});
	return { host, open, closed, opened: () => opened };
}

describe("NotebookEnvironmentHost", () => {
	it("registers the host_managed + conda_first lease once", async () => {
		const { host, open } = harness();

		await host.ensureRegistered();
		await host.ensureRegistered();

		expect(open).toHaveBeenCalledOnce();
		expect(open).toHaveBeenCalledWith({
			socketPath: "/tmp/runtimed.sock",
			condaMode: "host_managed",
			projectFileOrder: "conda_first",
		});
		await host.dispose();
	});

	it("re-opens the lease on refresh, closing the previous handle first", async () => {
		const { host, closed, opened } = harness();

		await host.ensureRegistered();
		await host.refresh();

		expect(opened()).toBe(2);
		expect(closed).toEqual([1]);
		await host.dispose();
		expect(closed).toEqual([1, 2]);
	});

	it("closes a handle that arrives after dispose instead of keeping it", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const close = vi.fn(async () => undefined);
		let openStarted = 0;
		const { host } = harness(async () => {
			openStarted += 1;
			await gate;
			return { close };
		});

		const registering = host.ensureRegistered();
		await vi.waitFor(() => expect(openStarted).toBe(1));
		const disposing = host.dispose();
		release();
		await registering;
		await disposing;

		expect(close).toHaveBeenCalledOnce();
	});

	it("treats a missing registration as no lease and retries on refresh", async () => {
		let registrations = 0;
		const { host } = harness(async () => {
			registrations += 1;
			return registrations === 1 ? null : { close: async () => undefined };
		});

		await host.ensureRegistered();
		await host.refresh();

		expect(registrations).toBe(2);
		await host.dispose();
	});
});
