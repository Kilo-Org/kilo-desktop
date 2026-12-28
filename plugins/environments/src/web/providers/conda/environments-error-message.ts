/**
 * User-facing messages for environments failures.
 *
 * FeatureErrors cross the IPC boundary as `"CODE: detail"` strings
 * (see contracts/common.ts). Surfacing that raw form to users leaks internal
 * fragments like
 * `PROVIDER_NOT_READY: anaconda-bridge-sidecar error: Unexpected error in
 * conda.create: KeyError`. This helper recovers the granular
 * {@link EnvironmentsErrorCode} and returns a short, actionable sentence
 * instead, falling back to a generic message when the error does not follow
 * the plugin's convention. The parsed detail and {@link PolicyNotice} come
 * along, so surfaces can show the raw solver output and the policy details
 * (`PolicyErrorDetails`).
 */

export {
	errorCardTitle,
	friendlyEnvironmentsError,
	isProviderNotReadyError,
	keyedBlockedPackages,
	needsAnacondaSignIn,
	type EnvironmentsOperation,
	type FriendlyEnvironmentsError,
	type FriendlyErrorOptions,
	type KeyedBlockedPackage,
} from "../../../contracts/common";
