import { ArrowLeftIcon, ArrowRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import type { AiProvider, CustomAiProvider } from "@kilo-desktop/plugin-core/contracts";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from "@kilo-desktop/ui/components/item";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { Separator } from "@kilo-desktop/ui/components/separator";
import {
	SettingsPageHeader,
	useSettingsBreadcrumbs,
} from "@kilo-desktop/ui/components/settings-page-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import {
	WizardStepIndicator,
	type WizardStep,
} from "@kilo-desktop/ui/components/wizard-step-indicator";

import { CustomProviderForm } from "./CustomProviderDialog";
import { ProviderConnectForm } from "./ProviderConnectDialog";

type AddProviderStep = "choose" | "configure";
type ProviderChoice = { type: "catalog"; provider: AiProvider } | { type: "custom" };

const STEPS: readonly WizardStep<AddProviderStep>[] = [
	{ id: "choose", label: "Choose provider" },
	{ id: "configure", label: "Configure" },
];

/**
 * Settings → AI Providers → Add AI Provider: a drill-down page in the Settings
 * column rather than a dialog over it.
 */
export function AddProviderView({
	providers,
	blockedIds,
	pending,
	connectError,
	saveError,
	onClose,
	onResetConnect,
	onResetSave,
	onConnect,
	onSaveCustom,
}: {
	providers: readonly AiProvider[];
	blockedIds: readonly string[];
	pending: boolean;
	connectError: string | null;
	saveError: string | null;
	onClose: () => void;
	onResetConnect: () => void;
	onResetSave: () => void;
	onConnect: (provider: AiProvider, apiKey: string) => Promise<void>;
	onSaveCustom: (input: CustomAiProvider) => Promise<void>;
}) {
	const [choice, setChoice] = useState<ProviderChoice | null>(null);
	const skipChooseStep = providers.length === 0;
	const custom = choice?.type === "custom" || skipChooseStep;
	const step: AddProviderStep = choice ? "configure" : "choose";

	const close = () => {
		if (pending) return;
		onResetConnect();
		onResetSave();
		onClose();
	};

	const back = () => {
		onResetConnect();
		onResetSave();
		setChoice(null);
	};

	const breadcrumbs = skipChooseStep
		? [{ label: "Add custom AI provider" }]
		: choice === null
			? [{ label: "Add AI Provider" }]
			: [
					{ label: "Add AI Provider", onSelect: back },
					{
						label: choice.type === "catalog" ? choice.provider.name : "Custom AI provider",
					},
				];

	useSettingsBreadcrumbs(breadcrumbs, { onSectionSelect: close });

	const stepIndicator = skipChooseStep ? undefined : (
		<WizardStepIndicator
			steps={STEPS}
			currentStep={step}
			busy={pending}
			qaPrefix="kilo-providers-add"
			canSelect={(candidate) => candidate === "choose" || choice !== null}
			onSelect={(candidate) => {
				if (candidate === "choose") back();
			}}
		/>
	);

	const pageQaId = custom
		? "kilo-providers-custom-page"
		: choice?.type === "catalog"
			? "kilo-providers-connect-page"
			: "kilo-providers-add-page";

	const title =
		choice?.type === "catalog"
			? `Add ${choice.provider.name}`
			: custom
				? "Add custom AI provider"
				: "Add AI Provider";

	const description =
		choice?.type === "catalog"
			? "Enter the API key to add this provider."
			: custom
				? "Add an OpenAI- or Anthropic-compatible endpoint."
				: "Connect a popular provider with an API key or add a custom endpoint.";

	const backAction =
		choice !== null && !skipChooseStep
			? { label: "Back to Add AI Provider", onClick: back }
			: { label: "Back to AI Providers", onClick: close };

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id={pageQaId}>
			<SettingsPageHeader
				title={title}
				description={description}
				actions={stepIndicator}
				leading={
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={backAction.label}
									disabled={pending}
									onClick={backAction.onClick}
									className="-mx-1.5 -my-0.5"
									data-qa-id="kilo-providers-add-back"
								/>
							}
						>
							<ArrowLeftIcon />
						</TooltipTrigger>
						<TooltipContent>{backAction.label}</TooltipContent>
					</Tooltip>
				}
			/>

			{choice?.type === "catalog" ? (
				<div className="border-border bg-card rounded-lg border p-4">
					<ProviderConnectForm
						pending={pending}
						error={connectError}
						onBack={back}
						onSubmit={(apiKey) => onConnect(choice.provider, apiKey)}
					/>
				</div>
			) : custom ? (
				<div className="border-border bg-card rounded-lg border p-4">
					<CustomProviderForm
						existing={null}
						blockedIds={blockedIds}
						pending={pending}
						error={saveError}
						{...(!skipChooseStep ? { onBack: back } : {})}
						onCancel={close}
						onSubmit={onSaveCustom}
					/>
				</div>
			) : (
				<div className="flex flex-col gap-4">
					<div className="flex flex-col gap-3">
						<p className="text-muted-foreground text-xs font-medium">Popular providers</p>
						<ItemGroup className="grid gap-2 sm:grid-cols-2">
							{providers.map((provider) => (
								<ProviderChoiceItem
									key={provider.id}
									provider={provider}
									disabled={pending}
									onSelect={() => {
										onResetConnect();
										setChoice({ type: "catalog", provider });
									}}
								/>
							))}
						</ItemGroup>
						<Separator />
						<Item
							render={<button type="button" disabled={pending} />}
							variant="outline"
							size="sm"
							className="bg-card hover:bg-muted min-w-0 flex-nowrap text-left"
							onClick={() => {
								onResetSave();
								setChoice({ type: "custom" });
							}}
							data-qa-id="kilo-providers-add-custom"
						>
							<ItemMedia className="border-border bg-background size-8 rounded-lg border">
								<PlusIcon className="size-4" />
							</ItemMedia>
							<ItemContent>
								<ItemTitle>Custom AI provider</ItemTitle>
							</ItemContent>
							<ItemActions>
								<ArrowRightIcon className="text-muted-foreground size-4" />
							</ItemActions>
						</Item>
					</div>

					<div className="flex justify-end">
						<Button type="button" variant="outline" disabled={pending} onClick={close}>
							Cancel
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}

function ProviderChoiceItem({
	provider,
	disabled,
	onSelect,
}: {
	provider: AiProvider;
	disabled: boolean;
	onSelect: () => void;
}) {
	return (
		<Item
			render={<button type="button" disabled={disabled} />}
			variant="outline"
			size="sm"
			className="bg-card hover:bg-muted min-w-0 flex-nowrap text-left"
			onClick={onSelect}
			data-qa-id={`kilo-providers-add-${provider.id}`}
		>
			<ItemMedia className="border-border bg-background size-8 rounded-lg border">
				<ProviderIcon
					provider={provider.id}
					variant="color"
					size={18}
					fallbackLabel={provider.name}
				/>
			</ItemMedia>
			<ItemContent>
				<ItemTitle>{provider.name}</ItemTitle>
			</ItemContent>
			<ItemActions>
				<ArrowRightIcon className="text-muted-foreground size-4" />
			</ItemActions>
		</Item>
	);
}
