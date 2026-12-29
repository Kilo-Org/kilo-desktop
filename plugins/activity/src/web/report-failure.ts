import { KernelError } from "@kilo-desktop/kernel";
import { toast } from "@kilo-desktop/ui/components/sonner";

/** An expected error says what to do; an unexpected one only gets the kernel's generic text. */
export const reasonOf = (error: unknown, fallback: string) =>
	error instanceof KernelError && error.code !== "INTERNAL" ? error.message : fallback;

/** Says why an action on an item didn't work. */
export const reportFailure = (title: string) => (error: unknown) => {
	toast.error(title, {
		description: reasonOf(error, "Please try again."),
	});
};
