import { KernelClipboard, KernelOs } from "@kilo-desktop/kernel";
import { useContextKey, useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	KiloAccount,
	type AccountState,
	type AccountStoreError,
	type DeviceSignInState,
	type KiloProfile,
	type OrganizationSwitchState,
} from "@kilo-desktop/plugin-core/contracts";

export interface KiloAccountView {
	/** True while waiting for the first account read. */
	readonly isLoading: boolean;
	/** The Kilo server can't be reached (browser mode, kilo.core not running, or it failed to start). */
	readonly connectionUnavailable: boolean;
	/** Why the account can't be read, while `connectionUnavailable`. */
	readonly unavailableMessage: string;
	/** Null while loading; otherwise whether Kilo credentials are present. */
	readonly signedIn: boolean | null;
	readonly profile: KiloProfile | null;
	readonly profileError: string | null;
	/** Signed out because Kilo stopped accepting the sign-in. */
	readonly signInExpired: boolean;
	readonly deviceSignIn: DeviceSignInState;
	readonly organizationSwitch: OrganizationSwitchState;
	readonly refreshing: boolean;
	/** A managed sign-out that needs another try; the account state is unchanged. */
	readonly signOutError: string | null;
	/** A pre-UTS Kilo sign-in waits on the managed reconnect. */
	readonly legacyAccount: boolean;
	/** Local credential-store failure reported by the CLI; blocks sign-in until resolved. */
	readonly storeError: AccountStoreError | undefined;
	signIn(): void;
	reconnect(): void;
	confirmSignIn(attemptID: string): void;
	cancelSignIn(): void;
	selectOrganization(organizationId: string | null): void;
	cancelOrganizationSwitch(): void;
	dismissOrganizationError(): void;
	signOut(): void;
	refresh(): void;
	openExternal(url: string): void;
	copyText(text: string): void;
}

const UNAVAILABLE: AccountState = {
	connection: "unavailable",
	signedIn: null,
	profile: null,
	profileError: null,
	signInExpired: false,
	deviceSignIn: { status: "idle" },
	organizationSwitch: { status: "idle" },
	refreshing: false,
	signOutError: null,
	legacyAccount: false,
};

const selectAccount = (state: AccountState) => state;
const ignore = () => undefined;

/**
 * The Kilo account for UI: kilo.core's account domain object plus its
 * actions. Without it (browser mode, kilo.core off) the account reads as
 * unavailable.
 */
export function useKiloAccount(): KiloAccountView {
	const account = useDomainObject(KiloAccount);
	const state = useDomainObjectState(KiloAccount, selectAccount) ?? UNAVAILABLE;
	const os = useDomainObject(KernelOs);
	const clipboard = useDomainObject(KernelClipboard);
	const desktop = useContextKey("kernel/desktop");

	const call = (run: (methods: NonNullable<typeof account>["methods"]) => Promise<unknown>) => {
		if (account) void run(account.methods).catch(ignore);
	};
	return {
		isLoading:
			state.connection === "pending" ||
			(state.connection === "connected" && state.signedIn === null) ||
			(state.signedIn === true && !state.profile && !state.profileError),
		connectionUnavailable: state.connection === "unavailable",
		unavailableMessage: desktop
			? "Unavailable while the Kilo server isn't running."
			: "Available in the desktop app.",
		signedIn: state.signedIn,
		profile: state.signedIn ? state.profile : null,
		profileError: state.profileError,
		signInExpired: state.signInExpired,
		deviceSignIn: state.deviceSignIn,
		organizationSwitch: state.organizationSwitch,
		refreshing: state.refreshing,
		signOutError: state.signOutError,
		legacyAccount: state.legacyAccount,
		storeError: state.storeError,
		signIn: () => call((methods) => methods.signIn(undefined)),
		reconnect: () => call((methods) => methods.reconnect(undefined)),
		confirmSignIn: (attemptID) => call((methods) => methods.confirmSignIn({ attemptID })),
		cancelSignIn: () => call((methods) => methods.cancelSignIn(undefined)),
		selectOrganization: (organizationId) =>
			call((methods) => methods.selectOrganization({ organizationId })),
		cancelOrganizationSwitch: () => call((methods) => methods.cancelOrganizationSwitch(undefined)),
		dismissOrganizationError: () => call((methods) => methods.dismissOrganizationError(undefined)),
		signOut: () => call((methods) => methods.signOut(undefined)),
		refresh: () => call((methods) => methods.refresh(undefined)),
		openExternal: (url) => void os?.methods.openExternal({ url }).catch(ignore),
		copyText: (text) => void clipboard?.methods.writeText({ text }).catch(ignore),
	};
}
