import { CopyIcon, EyeIcon, EyeOffIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { LocalConnectionInfo } from "../../contracts/index";
import { ConnectionRequestPopover } from "./ConnectionRequestPopover";

function ConnectionDetailRow({
	id,
	label,
	value,
	masked = false,
	onCopy,
}: {
	id: string;
	label: string;
	value: string | undefined;
	masked?: boolean;
	onCopy: (value: string) => void;
}) {
	const [revealed, setRevealed] = useState(false);
	const unavailable = value === undefined;

	return (
		<SummaryCard.Row className="py-3">
			<SummaryCard.Title className="shrink-0">
				<label htmlFor={id}>{label}</label>
			</SummaryCard.Title>
			<div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
				<input
					id={id}
					type={masked && !revealed && !unavailable ? "password" : "text"}
					value={value ?? "Unavailable"}
					readOnly
					autoComplete="off"
					spellCheck={false}
					className={cn(
						"text-muted-foreground min-w-0 flex-1 truncate bg-transparent pr-1.5 text-right font-mono text-xs outline-none select-all",
						unavailable && "opacity-50",
					)}
				/>
				{masked ? (
					<Button
						type="button"
						variant="secondary"
						size="icon-xs"
						disabled={unavailable}
						aria-label={revealed ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
						aria-pressed={revealed}
						onClick={() => setRevealed((current) => !current)}
					>
						{revealed ? <EyeOffIcon /> : <EyeIcon />}
					</Button>
				) : null}
				<Button
					type="button"
					variant="secondary"
					size="icon-xs"
					disabled={unavailable}
					aria-label={`Copy ${label.toLowerCase()}`}
					onClick={() => value && onCopy(value)}
				>
					<CopyIcon />
				</Button>
			</div>
		</SummaryCard.Row>
	);
}

export function ConnectionDetails({
	connection,
	modelId,
	onCopy,
}: {
	connection: LocalConnectionInfo | undefined;
	modelId: string | undefined;
	onCopy: (value: string) => void;
}) {
	return (
		<SettingsSection
			title="Connect"
			headingId="server-details-heading"
			actions={
				<ConnectionRequestPopover connection={connection} modelId={modelId} onCopy={onCopy} />
			}
			data-qa-id="local-model-server-details"
		>
			<SummaryCard.Group>
				<ConnectionDetailRow
					id="local-model-server-address"
					label="Server address"
					value={connection?.baseUrl}
					onCopy={onCopy}
				/>
				<ConnectionDetailRow
					id="local-model-server-api-key"
					label="API key"
					value={connection?.apiKey}
					masked
					onCopy={onCopy}
				/>
			</SummaryCard.Group>
		</SettingsSection>
	);
}
