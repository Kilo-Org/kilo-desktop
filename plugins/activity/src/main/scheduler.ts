/**
 * Decides when a background check is due; the coordinator owns the checks and
 * persists the one upcoming slot. A slot is a wall-clock time, not a tick, so
 * sleep, quitting and lost network leave at most one overdue slot to catch up on.
 *
 * Timers pause during sleep and nothing runs while `ready` is false, so the owner
 * calls `update` whenever the slot or anything `ready` reads changes.
 *
 * The interval also protects "Check again": both draw on discovery's 20 runs a
 * day, and this leaves some for the person even when the app never closes.
 */
export const CHECK_INTERVAL_MS = 90 * 60_000;

interface Schedule {
	/** The upcoming slot, or undefined when there is nothing to schedule. */
	readonly nextCheckAt: () => number | undefined;
	readonly ready: () => boolean;
	/** Runs or skips the due slot. Must move `nextCheckAt` forward before returning. */
	readonly onDue: () => void;
}

/** A slot further away than one interval means the clock was set back. */
export function isDue(slot: number, now = Date.now()) {
	return slot <= now || slot > now + CHECK_INTERVAL_MS;
}

export function createScheduler({ nextCheckAt, ready, onDue }: Schedule) {
	let timer: NodeJS.Timeout | undefined;
	function update() {
		clearTimeout(timer);
		const slot = nextCheckAt();
		if (slot === undefined || !ready()) return;
		if (isDue(slot)) {
			onDue();
			return;
		}
		timer = setTimeout(update, slot - Date.now());
		timer.unref();
	}
	return { update, stop: () => clearTimeout(timer) };
}
