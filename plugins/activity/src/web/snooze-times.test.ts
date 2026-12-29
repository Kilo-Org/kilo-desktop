import { expect, it } from "vitest";

import { snoozeChoices, toLocalInput } from "./snooze-times";

const labels = (now: Date) => snoozeChoices(now).map(({ label }) => label);
const until = (now: Date, label: string) =>
	snoozeChoices(now).find((choice) => choice.label === label)?.until;

it("orders today's choices by time and leaves out an evening that has begun", () => {
	const rest = ["Tomorrow", "Next week", "Indefinitely"];
	const at = (hour: number, minute = 0) => new Date(2026, 11, 29, hour, minute);
	expect(labels(at(16, 42))).toEqual(["In 1 hour", "This evening", "In 3 hours", ...rest]);
	expect(labels(at(9))).toEqual(["In 1 hour", "In 3 hours", "This evening", ...rest]);
	expect(labels(at(18))).toEqual(["In 1 hour", "In 3 hours", ...rest]);
});

it("counts tomorrow and next week in calendar days, across month and year ends", () => {
	const tuesday = new Date(2026, 11, 29, 16, 42);
	expect(until(tuesday, "Tomorrow")).toEqual(new Date(2026, 11, 30, 9));
	expect(until(tuesday, "Next week")).toEqual(new Date(2027, 0, 4, 9));
	expect(until(new Date(2027, 0, 4, 8), "Next week")).toEqual(new Date(2027, 0, 11, 9));
	expect(until(new Date(2027, 0, 3, 8), "Next week")).toEqual(new Date(2027, 0, 4, 9));
	expect(until(tuesday, "Indefinitely")).toBeNull();
});

it("writes local time for the date input", () => {
	expect(toLocalInput(new Date(2027, 0, 4, 9, 5))).toBe("2027-01-04T09:05");
});
