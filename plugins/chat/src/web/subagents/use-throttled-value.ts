import { useEffect, useRef, useState } from "react";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

/** `value`, updated at most once per `intervalMs`; the last value always arrives. */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
	const [shown, setShown] = useState(value);
	const latest = useLatestRef(value);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

	useEffect(() => {
		if (Object.is(value, shown)) return;
		timer.current ??= setTimeout(() => {
			timer.current = undefined;
			setShown(() => latest.current);
		}, intervalMs);
	}, [value, shown, intervalMs, latest]);

	useEffect(
		() => () => {
			clearTimeout(timer.current);
			timer.current = undefined;
		},
		[],
	);

	return shown;
}
