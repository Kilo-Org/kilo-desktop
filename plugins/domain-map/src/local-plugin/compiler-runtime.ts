// React Compiler's runtime (`react/compiler-runtime`) as an ES module over the
// app's shared React. React's own copy is CommonJS that `require`s "react",
// which a bundled ES module can't do once "react" is left to the app's import
// map; this is the same one-line hook, reading the app's React instance.
import * as React from "react";

interface CompilerInternals {
	readonly H: { useMemoCache(size: number): unknown[] };
}

const internals = (
	React as unknown as {
		readonly __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: CompilerInternals;
	}
).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

export function c(size: number): unknown[] {
	return internals.H.useMemoCache(size);
}
