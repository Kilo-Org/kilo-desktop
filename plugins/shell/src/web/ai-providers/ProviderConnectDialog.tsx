import { useId, useState, type FormEvent, type ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@kilo-desktop/ui/components/field";

import { ApiKeyField } from "./ApiKeyField";

type ProviderConnectFormProps = {
	pending: boolean;
	error: string | null;
	onBack: () => void;
	onSubmit(apiKey: string): Promise<void>;
};

type ProviderApiKeyFormProps = {
	description?: string;
	pending: boolean;
	error: string | null;
	secondaryAction: ReactNode;
	submitLabel: string;
	pendingLabel: string;
	inputQaId: string;
	submitQaId: string;
	placeholder?: string;
	onSubmit(apiKey: string): Promise<void>;
};

export function ProviderApiKeyForm({
	description,
	pending,
	error,
	secondaryAction,
	submitLabel,
	pendingLabel,
	inputQaId,
	submitQaId,
	placeholder,
	onSubmit,
}: ProviderApiKeyFormProps) {
	// Several inline editors can be expanded at once, so the input id must be unique per form.
	const inputId = useId();
	const [apiKey, setApiKey] = useState("");
	const [localError, setLocalError] = useState<string | null>(null);

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const key = apiKey.trim();
		if (!key) {
			setLocalError("API key is required");
			return;
		}
		setLocalError(null);
		void onSubmit(key);
	};

	return (
		<form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
			<FieldGroup>
				<Field data-invalid={Boolean(localError || error) || undefined}>
					<FieldLabel htmlFor={inputId}>API key</FieldLabel>
					<ApiKeyField
						id={inputId}
						invalid={Boolean(localError || error)}
						value={apiKey}
						onChange={setApiKey}
						qaId={inputQaId}
						{...(placeholder ? { placeholder } : {})}
					/>
					{description ? <FieldDescription>{description}</FieldDescription> : null}
					{localError || error ? <FieldError>{localError ?? error}</FieldError> : null}
				</Field>
			</FieldGroup>
			<div className="flex justify-end gap-2">
				{secondaryAction}
				<Button type="submit" disabled={pending} data-qa-id={submitQaId}>
					{pending ? pendingLabel : submitLabel}
				</Button>
			</div>
		</form>
	);
}

export function ProviderConnectForm({
	pending,
	error,
	onBack,
	onSubmit,
}: ProviderConnectFormProps) {
	return (
		<ProviderApiKeyForm
			pending={pending}
			error={error}
			secondaryAction={
				<Button type="button" variant="outline" disabled={pending} onClick={onBack}>
					Back
				</Button>
			}
			submitLabel="Add AI Provider"
			pendingLabel="Adding…"
			inputQaId="kilo-providers-api-key"
			submitQaId="kilo-providers-connect"
			onSubmit={onSubmit}
		/>
	);
}
