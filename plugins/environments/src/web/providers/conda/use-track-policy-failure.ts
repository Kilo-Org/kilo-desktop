import { useEffect, useRef } from "react";

import { ENVIRONMENTS_TELEMETRY_EVENTS } from "../../../contracts/index";
import { policyBlockedTelemetry } from "../../../shared/policy-telemetry";
import { useTrack } from "../../app";

/**
 * Reports a failure shown in Settings as `environment-policy-blocked`
 * (`surface: "ui"`) when it is a package-policy block, an Anaconda sign-in
 * refusal or a solve failure with a policy note; other failures send nothing.
 */
export function useTrackPolicyFailure(): (reason: unknown) => void {
	const track = useTrack();
	return (reason) => {
		const data = policyBlockedTelemetry(reason, "ui");
		if (data) track(ENVIRONMENTS_TELEMETRY_EVENTS.environmentPolicyBlocked, data);
	};
}

const UNREPORTED = Symbol("unreported");

/**
 * Reports each failure a component shows ({@link useTrackPolicyFailure}) once
 * per failure value: re-renders with the same error do not duplicate the event,
 * while a retry that settles on a new failure while mounted is reported.
 */
export function useReportPolicyFailureOnce(reason: unknown): void {
	const trackPolicyFailure = useTrackPolicyFailure();
	const lastReported = useRef<unknown>(UNREPORTED);
	useEffect(() => {
		if (reason === undefined) {
			lastReported.current = UNREPORTED;
			return;
		}
		if (Object.is(lastReported.current, reason)) return;
		lastReported.current = reason;
		trackPolicyFailure(reason);
	}, [reason, trackPolicyFailure]);
}
