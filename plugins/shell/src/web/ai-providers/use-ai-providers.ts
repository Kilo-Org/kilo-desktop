import { useEffect, useRef, useState } from "react";

import { KernelClipboard, KernelOs, type DomainObjectMethods } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	AiProviders,
	type AiProviderOAuthAuthorization,
	type CustomAiProvider,
	type AiProvidersState,
} from "@kilo-desktop/plugin-core/contracts";

type AiProvidersMethods = DomainObjectMethods<typeof AiProviders>;

const ignore = () => undefined;

/** What a failure belongs to: the editors and dialogs show their own; the page shows the rest. */
type Operation = "load" | "connect" | "save" | "disconnect";

type Errors = Partial<Record<Operation, string>>;

const selectById = (state: AiProvidersState) => state.byId;
const selectReady = (state: AiProvidersState) => state.ready;

function message(error: unknown): string {
	return error instanceof Error && error.message ? error.message : String(error);
}

function withError(errors: Errors, operation: Operation, error: string | undefined): Errors {
	const rest = { ...errors };
	delete rest[operation];
	return error === undefined ? rest : { ...rest, [operation]: error };
}

/** Awaits `work`, reporting its outcome; a failure is still rethrown. */
async function settle(
	work: () => Promise<unknown>,
	report: { succeeded(): void; failed(error: unknown): void; settled(): void },
): Promise<void> {
	try {
		await work();
		report.succeeded();
	} catch (error) {
		report.failed(error);
		throw error;
	} finally {
		report.settled();
	}
}

/**
 * The AI providers of `kilo.core/ai-providers` and the changes the list makes to
 * them. While kilo.core hasn't read them yet, the list asks it to (which
 * starts the server); a failed read is the `load` error, retried by
 * `reload`. kilo.core re-reads after each change, so the state that comes
 * back is the result; only one change is in flight at a time (`pending`).
 * A change clears the error of its own kind when it starts, and every error
 * when it succeeds.
 */
export function useAiProviders() {
	const handle = useDomainObject(AiProviders);
	const os = useDomainObject(KernelOs);
	const clipboard = useDomainObject(KernelClipboard);
	const aiProviders = useDomainObjectState(AiProviders, selectById);
	const ready = useDomainObjectState(AiProviders, selectReady) ?? false;
	const [errors, setErrors] = useState<Errors>({});
	const [running, setRunning] = useState(0);
	const [loading, setLoading] = useState(false);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const setError = (operation: Operation, error: string | undefined) => {
		if (!mounted.current) return;
		setErrors((current) => withError(current, operation, error));
	};

	const reload = async () => {
		if (!handle) return;
		setLoading(true);
		setError("load", undefined);
		try {
			await handle.methods.refresh(undefined);
		} catch (error) {
			setError("load", message(error));
		}
		if (mounted.current) setLoading(false);
	};

	const requested = useRef(false);
	// The request runs once (`requested`), and `reload` only sets state while mounted.
	// react-doctor-disable-next-line react-doctor/no-set-state-after-await-in-effect
	useEffect(() => {
		if (!handle || ready || requested.current) return;
		requested.current = true;
		void reload();
	}, [handle, ready, reload]);

	const run = async (
		operation: Operation,
		change: (methods: AiProvidersMethods) => Promise<unknown>,
	) => {
		if (!handle) throw new Error("Kilo isn't available.");
		setRunning((count) => count + 1);
		setError(operation, undefined);
		await settle(() => change(handle.methods), {
			succeeded: () => {
				if (mounted.current) setErrors({});
			},
			failed: (error) => setError(operation, message(error)),
			settled: () => {
				if (mounted.current) setRunning((count) => count - 1);
			},
		});
	};

	const readCustom = (aiProviderId: string) =>
		handle ? handle.methods.custom({ aiProviderId }) : Promise.resolve(null);

	const presentEnv = (names: readonly string[]) =>
		handle
			? handle.methods.presentEnv({ names: [...names] })
			: Promise.resolve({ names: [] as string[] });

	const authorizeOAuth = async (
		aiProviderId: string,
		method: number,
		inputs?: Record<string, string>,
	): Promise<AiProviderOAuthAuthorization> => {
		if (!handle) throw new Error("Kilo isn't available.");
		return handle.methods.authorizeOAuth({
			aiProviderId,
			method,
			...(inputs && Object.keys(inputs).length > 0 ? { inputs } : {}),
		});
	};

	const completeOAuth = async (
		aiProviderId: string,
		method: number,
		code?: string,
	): Promise<void> => {
		if (!handle) throw new Error("Kilo isn't available.");
		await handle.methods.completeOAuth({
			aiProviderId,
			method,
			...(code ? { code } : {}),
		});
		if (mounted.current) setErrors({});
	};

	const cancelOAuth = (aiProviderId: string): void => {
		if (!handle) return;
		void handle.methods.cancelOAuth({ aiProviderId }).catch(ignore);
	};

	const openExternal = (url: string): void => {
		void os?.methods.openExternal({ url }).catch(ignore);
	};

	const copyText = (text: string): void => {
		void clipboard?.methods.writeText({ text }).catch(ignore);
	};

	return {
		available: handle !== null,
		aiProviders: aiProviders ?? {},
		ready,
		loading: !ready && (loading || errors.load === undefined),
		loadFailed: !ready && errors.load !== undefined,
		pending: running > 0,
		/** The latest failure the page shows, newest kind first. */
		error: errors.connect ?? errors.disconnect ?? errors.save ?? errors.load ?? null,
		connectError: errors.connect ?? null,
		saveError: errors.save ?? null,
		reload,
		resetConnect: () => setError("connect", undefined),
		resetSave: () => setError("save", undefined),
		connect: (aiProviderId: string, apiKey: string, metadata?: Record<string, string>) =>
			run("connect", (methods) =>
				methods.connect({
					aiProviderId,
					apiKey,
					...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
				}),
			),
		authorizeOAuth,
		completeOAuth,
		cancelOAuth,
		disconnect: (aiProviderId: string) =>
			run("disconnect", (methods) => methods.disconnect({ aiProviderId })),
		saveCustom: (provider: CustomAiProvider) =>
			run("save", (methods) => methods.saveCustom(provider)),
		readCustom,
		presentEnv,
		openExternal,
		copyText,
	};
}

export type AiProvidersModel = ReturnType<typeof useAiProviders>;
