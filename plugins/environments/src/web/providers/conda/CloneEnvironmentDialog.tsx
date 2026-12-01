import { ArrowLeftIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Field, FieldError, FieldLabel } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	SettingsPageHeader,
	useSettingsBreadcrumbs,
} from "@kilo-desktop/ui/components/settings-page-header";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import type { CondaEnv } from "../../../contracts/providers/conda";
import { useConda, useCondaMutation } from "../../conda";
import { environmentDisplayName, validateEnvironmentName } from "./environment-display";
import { friendlyEnvironmentsError } from "./environments-error-message";

interface CloneEnvironmentDialogProps {
	env: CondaEnv;
	open?: boolean;
	parentLabel?: string;
	onBackToList?: () => void;
	onClose: () => void;
}

export function CloneEnvironmentDialog({
	env,
	open = true,
	parentLabel,
	onBackToList,
	onClose,
}: CloneEnvironmentDialogProps) {
	if (!open) return null;
	return (
		<CloneEnvironmentView
			env={env}
			{...(parentLabel ? { parentLabel } : {})}
			{...(onBackToList ? { onBackToList } : {})}
			onClose={onClose}
		/>
	);
}

function CloneEnvironmentView({
	env,
	parentLabel,
	onBackToList,
	onClose,
}: Omit<CloneEnvironmentDialogProps, "open">) {
	const conda = useConda();
	const sourceName = environmentDisplayName(env);
	const [name, setName] = useState(`${env.name || sourceName}-copy`);
	const [validationError, setValidationError] = useState<string | null>(null);
	const [serverError, setServerError] = useState<string | null>(null);

	const mutation = useCondaMutation(conda, "cloneEnvironment", {
		invalidates: ["listEnvironments"],
	});

	function validate(): boolean {
		const nameError = validateEnvironmentName(name);
		if (nameError) {
			setValidationError(nameError);
			return false;
		}
		setValidationError(null);
		return true;
	}

	function handleSubmit(e: FormEvent) {
		e.preventDefault();
		if (!validate()) return;
		if (!env.name) {
			setServerError("Cannot clone a prefix-only environment by name.");
			return;
		}

		setServerError(null);
		mutation.mutate(
			{ sourceName: env.name, sourcePrefix: env.prefix, name: name.trim() },
			{
				onSuccess: () => onClose(),
				onError: (reason) =>
					setServerError(friendlyEnvironmentsError(reason, "Could not clone environment.")),
			},
		);
	}

	const close = () => {
		if (mutation.isPending) return;
		onClose();
	};

	const breadcrumbs = parentLabel
		? [{ label: parentLabel, onSelect: close }, { label: "Clone" }]
		: [{ label: `Clone ${sourceName}` }];

	useSettingsBreadcrumbs(breadcrumbs, {
		onSectionSelect: onBackToList ?? close,
	});

	const backLabel = parentLabel ? `Back to ${parentLabel}` : "Back to Conda Environments";

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="environments-clone-page">
			<SettingsPageHeader
				title={`Clone ${sourceName}`}
				description={`Create a new environment with the same packages as ${sourceName}.`}
				leading={
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={backLabel}
									disabled={mutation.isPending}
									onClick={close}
									className="-mx-1.5 -my-0.5"
									data-qa-id="environments-clone-back"
								/>
							}
						>
							<ArrowLeftIcon />
						</TooltipTrigger>
						<TooltipContent>{backLabel}</TooltipContent>
					</Tooltip>
				}
			/>

			<form
				onSubmit={handleSubmit}
				className="border-border bg-card flex min-w-0 flex-col gap-4 rounded-lg border p-4"
			>
				<Field data-invalid={validationError ? true : undefined}>
					<FieldLabel htmlFor="environments-clone-name">New name</FieldLabel>
					<Input
						id="environments-clone-name"
						value={name}
						aria-invalid={validationError ? true : undefined}
						onChange={(e) => setName(e.target.value)}
						autoFocus
						data-qa-id="environments-clone-name"
					/>
					{validationError ? <FieldError>{validationError}</FieldError> : null}
				</Field>

				{serverError ? <FieldError>{serverError}</FieldError> : null}

				<div className="flex items-center justify-end gap-2">
					<Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>
						Cancel
					</Button>
					<Button
						type="submit"
						disabled={mutation.isPending}
						data-qa-id="environments-clone-submit"
					>
						{mutation.isPending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
						{mutation.isPending ? "Cloning…" : "Clone"}
					</Button>
				</div>
			</form>
		</div>
	);
}
