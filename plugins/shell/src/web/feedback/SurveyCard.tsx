import { XIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";

/**
 * The survey invitation, as designed: a small card in the toast stack. The
 * copy belongs to the campaign in `main/feedback/campaign.ts`; change both
 * for a new survey.
 */
export function SurveyCard({
	onAccept,
	onDecline,
}: {
	readonly onAccept: () => void;
	readonly onDecline: () => void;
}) {
	return (
		<section
			aria-labelledby="survey-prompt-title"
			className="bg-popover text-popover-foreground relative w-(--width) rounded-lg border p-4 shadow-lg"
			data-qa-id="survey-prompt"
		>
			<Button
				variant="ghost"
				size="icon-xs"
				aria-label="Close survey invitation"
				className="text-muted-foreground absolute top-2 right-2"
				onClick={onDecline}
				data-qa-id="survey-prompt-close"
			>
				<XIcon />
			</Button>
			<h2 id="survey-prompt-title" className="pr-6 text-sm font-medium">
				Got 7 minutes?
			</h2>
			<p className="text-muted-foreground mt-1 text-xs">
				Tell us how Kilo Desktop is working for you. Finish the survey and you're entered to win a
				$100 gift card.
			</p>
			<div className="mt-3 flex items-center gap-2">
				<Button size="xs" onClick={onAccept} data-qa-id="survey-prompt-accept">
					Let's go
				</Button>
				<Button size="xs" variant="ghost" onClick={onDecline} data-qa-id="survey-prompt-skip">
					Skip
				</Button>
			</div>
		</section>
	);
}
