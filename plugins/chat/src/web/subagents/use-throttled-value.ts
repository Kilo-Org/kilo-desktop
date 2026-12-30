import { useEffect, useState } from "react";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

/** `value`, updated at most once per `intervalMs`; the last value always arrives. */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
	const [shown, setShown] = useState(value);
	const latest = useLatestRef(value);
	const behind = !Object.is(value, shown);

	// Not keyed on `value`: a new one must join the running wait, not restart it.
	// Keyed on `shown`: one that arrives as the wait ends starts the next.
	useEffect(() => {
		if (!behind || Object.is(latest.current, shown)) return;
		const timer = setTimeout(() => setShown(() => latest.current), intervalMs);
		return () => clearTimeout(timer);
	}, [behind, shown, intervalMs, latest]);

	return shown;
}
