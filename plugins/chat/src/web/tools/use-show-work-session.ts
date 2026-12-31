import { KernelWindows } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { WorkSessions, WorkSessionNavigation } from "@kilo-desktop/plugin-work-sessions/contracts";

/**
 * Shows a work session in this window or, from a pop-out (which has no
 * `WorkSessionNavigation`), in the main window, brought to the front.
 */
export function useShowWorkSession(): (workSessionId: string) => Promise<void> {
	const window = useDomainObject(WorkSessionNavigation);
	const workSessions = useDomainObject(WorkSessions);
	const windows = useDomainObject(KernelWindows);
	return async (workSessionId) => {
		if (window) {
			await window.methods.openWorkSession({ workSessionId });
			return;
		}
		await workSessions?.methods.requestOpen({ id: workSessionId });
		await windows?.methods.focusMain(undefined);
	};
}
