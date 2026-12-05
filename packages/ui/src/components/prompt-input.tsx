import * as React from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

/*
 * The chrome of AI Elements' Prompt Input (shadcn/ui), for an input the
 * caller brings (a textarea, a rich editor): the bordered shell, which marks
 * a file dragged over it with `data-dragging`, the body holding the input,
 * and the footer with its tools and the submit control.
 * local: no form or textarea of its own; the caller owns submission and
 * the drop handling.
 */

function PromptInput({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="prompt-input"
			className={cn(
				"flex w-full flex-col gap-2 rounded-xl border border-border-subtle px-2 pt-2 pb-2 transition-[border-color,outline-color,box-shadow] data-[dragging=true]:border-dashed data-[dragging=true]:border-ring",
				className,
			)}
			{...props}
		/>
	);
}

function PromptInputBody({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div data-slot="prompt-input-body" className={cn("flex flex-col", className)} {...props} />
	);
}

function PromptInputFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="prompt-input-footer"
			className={cn("relative flex items-center justify-between gap-1.5", className)}
			{...props}
		/>
	);
}

function PromptInputTools({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="prompt-input-tools"
			className={cn("flex min-w-0 items-center gap-0", className)}
			{...props}
		/>
	);
}

export { PromptInput, PromptInputBody, PromptInputFooter, PromptInputTools };
