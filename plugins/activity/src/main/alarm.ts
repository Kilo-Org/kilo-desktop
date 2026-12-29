/** The longest a timer can wait (about 24 days). A later time is reached in steps. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/**
 * Calls `onDue` when the earliest snooze ends. The time is a wall-clock one: timers
 * pause during sleep, so the owner calls `update` on waking and whenever it changes.
 */
export function createAlarm({
	nextAt,
	onDue,
}: {
	readonly nextAt: () => number | undefined;
	/** Must clear everything due before returning. */
	readonly onDue: () => void;
}) {
	let timer: NodeJS.Timeout | undefined;
	function update() {
		clearTimeout(timer);
		if ((nextAt() ?? Infinity) <= Date.now()) onDue();
		const at = nextAt();
		if (at === undefined) return;
		timer = setTimeout(update, Math.min(at - Date.now(), MAX_TIMEOUT_MS));
		timer.unref();
	}
	return { update, stop: () => clearTimeout(timer) };
}
