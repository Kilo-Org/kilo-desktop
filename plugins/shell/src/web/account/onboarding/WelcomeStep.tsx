import { ArrowRightIcon } from "lucide-react";
import { useRef } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import { DialogDescription, DialogTitle } from "@kilo-desktop/ui/components/dialog";
import { KILO_TERMS_URL } from "@kilo-desktop/plugin-core/contracts";

import { KiloWelcomeLogo } from "@kilo-desktop/ui/components/brand/kilo-welcome-logo";

import { DotGrid } from "./DotGrid";
import "./WelcomeStep.css";

/**
 * Opening splash, modelled on the kilo.ai hero. The Kilo logo drops onto the
 * interactive dot grid and its landing sends a gradient ripple across the
 * window; the copy then blurs up. The pointer drags a glowing trail through
 * the dots, a click anywhere sends another ripple, and hovering the logo plays
 * the animated mark. Get started stays disabled until the user accepts the
 * terms of service.
 */
export function WelcomeStep({
	termsAccepted,
	busy = false,
	error = null,
	onTermsAcceptedChange,
	onContinue,
}: {
	termsAccepted: boolean;
	/** Recording the acceptance is in flight. */
	busy?: boolean;
	error?: string | null;
	onTermsAcceptedChange: (accepted: boolean) => void;
	onContinue: () => void;
}) {
	const logoRef = useRef<HTMLDivElement>(null);

	return (
		<div
			data-qa-id="onboarding-welcome"
			className="relative isolate flex flex-1 flex-col items-center justify-center gap-7 overflow-hidden px-6 pt-12 pb-16 text-center"
		>
			<div aria-hidden="true" className="absolute inset-0 -z-10">
				<DotGrid introOrigin={logoRef} />
			</div>

			<div className="flex flex-col items-center gap-5">
				<div className="welcome-logo-enter">
					{/* The ripple starts from the mark itself, not the whole lockup. */}
					<div ref={logoRef}>
						<KiloWelcomeLogo className="text-foreground mb-0" sizeClassName="size-16" />
					</div>
				</div>

				<div className="flex flex-col items-center gap-2">
					{/* DialogTitle renders its children inside the h1. */}
					{/* react-doctor-disable-next-line react-doctor/heading-has-content */}
					<DialogTitle
						render={<h1 />}
						className="welcome-title-enter text-3xl font-medium tracking-tight"
					>
						Welcome to Kilo
					</DialogTitle>
					<DialogDescription className="welcome-subtitle-enter max-w-md text-[15px] text-balance">
						Your agentic workspace for code, data, and models
					</DialogDescription>
				</div>
			</div>

			<div className="welcome-action-enter flex w-full max-w-[400px] flex-col items-center gap-4">
				<label className="group bg-muted/60 dark:bg-card/90 hover:bg-muted/80 dark:hover:bg-card text-muted-foreground hover:text-foreground/85 flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-xl px-4 py-2.5 text-left text-sm backdrop-blur-sm transition-colors">
					<Checkbox
						className="border-muted-foreground/70 group-hover:not-data-checked:not-group-has-[a:hover]:border-foreground size-[18px] rounded-[5px] transition-[scale,border-color,background-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.94] [&_svg]:size-3.5"
						checked={termsAccepted}
						onCheckedChange={(checked) => onTermsAcceptedChange(checked === true)}
						data-qa-id="onboarding-accept-terms"
					/>
					<span className="leading-snug text-pretty">
						By checking this box, I&nbsp;agree to the{" "}
						<a
							href={KILO_TERMS_URL}
							target="_blank"
							rel="noreferrer"
							onClick={(event) => event.stopPropagation()}
							className="text-foreground decoration-foreground/45 hover:decoration-foreground font-medium whitespace-nowrap underline underline-offset-3 transition-colors"
							data-qa-id="onboarding-terms-link"
						>
							terms of service
						</a>
						.
					</span>
				</label>
				{error ? (
					<p role="alert" className="text-destructive text-sm" data-qa-id="onboarding-terms-error">
						{error}
					</p>
				) : null}
				<Button
					type="button"
					size="lg"
					disabled={!termsAccepted || busy}
					onClick={onContinue}
					className="bg-primary-brand text-primary-brand-foreground border-primary-brand-edge hover:bg-primary-brand/90 disabled:bg-muted/60 dark:disabled:bg-card/90 disabled:text-muted-foreground/70 h-10 rounded-xl px-4 text-sm font-medium transition-[scale,background-color,color,border-color] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97] disabled:border-transparent disabled:opacity-100 has-data-[icon=inline-end]:pr-3.5"
					data-qa-id="onboarding-get-started"
				>
					Get started
					<ArrowRightIcon
						data-icon="inline-end"
						className="transition-[translate] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none pointer-fine:group-hover/button:translate-x-0.5 motion-reduce:pointer-fine:group-hover/button:translate-x-0"
					/>
				</Button>
			</div>
		</div>
	);
}
