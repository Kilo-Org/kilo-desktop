import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatEnvironmentsErrorMessage } from "../../../contracts/common";
import { bootEnvironmentsHost } from "../../../test/environments-host";
import { useReportPolicyFailureOnce } from "./use-track-policy-failure";

afterEach(cleanup);

describe("useReportPolicyFailureOnce", () => {
	it("reports each distinct failure once and reports new policy failures after retries", async () => {
		const host = await bootEnvironmentsHost();
		const wrapper = ({ children }: { children: ReactNode }) => host.wrap(children);
		const networkError = new Error("network timeout");
		const notSignedIn = new Error(
			formatEnvironmentsErrorMessage("NOT_SIGNED_IN", "Sign in to use acme/main", {
				refused: { org: "acme", channel: "acme/main" },
			}),
		);
		const accessDenied = new Error(
			formatEnvironmentsErrorMessage("CHANNEL_ACCESS_DENIED", "No access to acme/main", {
				refused: { org: "acme", channel: "acme/main" },
			}),
		);

		const { rerender } = renderHook(
			({ reason }: { reason: unknown }) => {
				useReportPolicyFailureOnce(reason);
			},
			{
				initialProps: { reason: undefined as unknown },
				wrapper,
			},
		);
		await host.main.flush();
		expect(host.tracked).toEqual([]);

		// First error is not a policy failure — nothing tracked, and does not block later retries.
		rerender({ reason: networkError });
		await host.main.flush();
		expect(host.tracked).toEqual([]);

		// Retry settles on NOT_SIGNED_IN while still mounted.
		rerender({ reason: notSignedIn });
		await vi.waitFor(() => expect(host.tracked).toHaveLength(1));
		expect(host.tracked[0]).toMatchObject({
			event: "Environment Policy Blocked",
			data: expect.objectContaining({ surface: "ui", errorCode: "NOT_SIGNED_IN" }),
		});

		// Re-rendering with the same error instance does not report again.
		rerender({ reason: notSignedIn });
		await host.main.flush();
		expect(host.tracked).toHaveLength(1);

		// Another retry changes the error to CHANNEL_ACCESS_DENIED while still mounted.
		rerender({ reason: accessDenied });
		await vi.waitFor(() => expect(host.tracked).toHaveLength(2));
		expect(host.tracked[1]).toMatchObject({
			event: "Environment Policy Blocked",
			data: expect.objectContaining({ surface: "ui", errorCode: "CHANNEL_ACCESS_DENIED" }),
		});
	});
});
