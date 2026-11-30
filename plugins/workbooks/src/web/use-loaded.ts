import { useEffect, useState } from "react";

export type Loaded<T> = { readonly value: T } | { readonly error: string };

/**
 * What `load(source, key)` resolves to, or why it failed; null while it
 * runs. Loads again whenever `source` or `key` changes (by identity), and
 * drops answers for an earlier key. Pass a module-level `load`, so it is
 * stable across renders.
 */
export function useLoaded<S, K, T>(
	source: S | undefined,
	key: K,
	load: (source: S, key: K) => Promise<T>,
): Loaded<T> | null {
	const [loaded, setLoaded] = useState<{ key: K; value: Loaded<T> } | null>(null);
	useEffect(() => {
		if (source === undefined) return;
		let current = true;
		load(source, key)
			.then(
				(value): Loaded<T> => ({ value }),
				(error: unknown): Loaded<T> => ({
					error: error instanceof Error ? error.message : String(error),
				}),
			)
			.then((value) => {
				if (current) setLoaded({ key, value });
			});
		return () => {
			current = false;
		};
	}, [source, key, load]);
	return loaded?.key === key ? loaded.value : null;
}
