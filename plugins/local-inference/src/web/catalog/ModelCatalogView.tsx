import { ArrowLeftIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	SettingsPageHeader,
	useSettingsBreadcrumbs,
} from "@kilo-desktop/ui/components/settings-page-header";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import type { ModelCatalogEntry } from "../../contracts/index";
import { LocalModelCatalog } from "./ModelCatalog";
import { useModelCatalogDescription } from "./ModelCatalogAccess";

/**
 * Settings → Local Model Server → Model Catalog: a drill-down page of the
 * Local Model Server section, not a dialog over it, in the same column as
 * every other Settings page. A chosen model's details open under its row.
 * The selection lives in the URL, so the caller only renders what it's told
 * and reports what the user chose.
 */
export function ModelCatalogView({
	selectedModelId,
	renderDetail,
	onBack,
	onSelectModel,
}: {
	readonly selectedModelId: string | undefined;
	readonly renderDetail: (model: ModelCatalogEntry) => ReactNode;
	readonly onBack: () => void;
	readonly onSelectModel: (model: ModelCatalogEntry | undefined) => void;
}) {
	const description = useModelCatalogDescription();
	useSettingsBreadcrumbs([{ label: "Model Catalog" }], { onSectionSelect: onBack });
	return (
		<div className="flex min-w-0 flex-col gap-4" data-qa-id="local-model-catalog-page">
			<SettingsPageHeader
				title="Model Catalog"
				description={description}
				titleQaId="local-model-catalog-title"
				leading={
					<Tooltip>
						<TooltipTrigger
							render={
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label="Back to Local Model Server"
									onClick={onBack}
									className="-mx-1.5 -my-0.5"
									data-qa-id="local-model-catalog-back"
								/>
							}
						>
							<ArrowLeftIcon />
						</TooltipTrigger>
						<TooltipContent>Back to Local Model Server</TooltipContent>
					</Tooltip>
				}
			/>
			<div className="flex min-h-full flex-1 flex-col" data-qa-id="model-catalog-pane">
				<LocalModelCatalog
					onSelectModel={onSelectModel}
					selectedModelId={selectedModelId}
					renderDetail={renderDetail}
				/>
			</div>
		</div>
	);
}
