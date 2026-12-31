import { useEffect, useEffectEvent, useRef, useState } from "react";

export type WriteText = (text: string) => Promise<void>;

export interface CopyToClipboardState {
	readonly value?: string | undefined;
	readonly error?: Error | undefined;
}

export interface UseCopyConfirmationOptions {
	/** The label being copied; a change ends the confirmation of an earlier copy. */
	readonly value?: string | undefined;
	readonly copiedDuration?: number | undefined;
	readonly onError?: ((error: Error) => void) | undefined;
}

/**
 * Copies text asynchronously through an injected `writeText` (the app's
 * renderer copies through `kernel/clipboard`, which this package can't import).
 * Each copy sets a new state object, whether it repeats the last value or not.
 */
export function useCopyToClipboard(
	writeText: WriteText,
): [CopyToClipboardState, (value: string) => void] {
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
	const [state, setState] = useState<CopyToClipboardState>({
		value: undefined,
		error: undefined,
	});

	const copyToClipboard = (value: string) => {
		if (!mounted.current) return;
		if (value === "") {
			setState({ value, error: new Error("Cannot copy empty string to clipboard.") });
			return;
		}
		writeText(value).then(
			() => {
				if (mounted.current) setState({ value, error: undefined });
			},
			(error: unknown) => {
				if (!mounted.current) return;
				setState({ value, error: error instanceof Error ? error : new Error(String(error)) });
			},
		);
	};

	return [state, copyToClipboard];
}

/**
 * Copies text through `writeText` and keeps `isCopied` true for
 * `copiedDuration` ms (restarting on repeat copies and clearing on unmount or
 * when `options.value` changes).
 */
export function useCopyConfirmation(
	writeText: WriteText,
	options?: UseCopyConfirmationOptions,
): readonly [isCopied: boolean, copyToClipboard: (value: string) => void] {
	const [state, copyToClipboard] = useCopyToClipboard(writeText);
	// The copy whose confirmation has ended, by timing out or because `value`
	// moved on. Every copy is a new state object, so a repeat copy shows the
	// confirmation again and restarts its timer; unmounting (a virtualized row
	// scrolled away) clears the timer.
	const [expired, setExpired] = useState<CopyToClipboardState | null>(null);
	const expectedValue = options?.value;
	// Ending the confirmation on a value change is recorded, not derived: a
	// derived answer would revive the old copy's check mark if `value` came back
	// within its window (a footer re-pointed at another worktree and back).
	const [observedValue, setObservedValue] = useState(expectedValue);
	if (expectedValue !== observedValue) {
		setObservedValue(expectedValue);
		setExpired(state);
	}
	const isCopied =
		state.value !== undefined &&
		!state.error &&
		expired !== state &&
		(expectedValue === undefined || state.value === expectedValue);
	const reportError = useEffectEvent((error: Error) => options?.onError?.(error));
	const confirmFor = useEffectEvent(() => options?.copiedDuration ?? 2000);
	useEffect(() => {
		if (state.value === undefined) return;
		if (state.error) {
			// Reports a failure from the clipboard hook's async state; the parent only logs or toasts it.
			// react-doctor-disable-next-line react-doctor/no-pass-live-state-to-parent, react-doctor/no-prop-callback-in-effect
			reportError(state.error);
			return;
		}
		const timer = setTimeout(() => setExpired(state), confirmFor());
		return () => clearTimeout(timer);
	}, [state]);
	return [isCopied, copyToClipboard];
}
