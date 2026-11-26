import { BinaryIcon, EyeIcon, MessageCircleIcon, WrenchIcon } from "lucide-react";

import { Badge } from "@kilo-desktop/ui/components/badge";

import type {
	LocalInferenceHardwareProfile,
	LocalModel,
	ModelCatalogEntry,
	ModelDownload,
} from "../../contracts/index";
import type { DownloadIdentity } from "./catalog-downloads";
import { ModelDownloadSection } from "./ModelDownloadSection";
import { formatParameterCount } from "../models/model-format";

const capabilityBadgeDefinitions = [
	{ id: "chat", label: "Chat", icon: MessageCircleIcon },
	{ id: "toolCalling", label: "Tool calling", icon: WrenchIcon },
	{ id: "vision", label: "Vision", icon: EyeIcon },
	{ id: "embedding", label: "Embeddings", icon: BinaryIcon },
] as const;

function ModelDetailsSection({ model }: { model: ModelCatalogEntry }) {
	const details = [
		{ label: "Parameters", value: formatParameterCount(model.numParameters) },
		{ label: "Context Window", value: `${model.contextWindowSize.toLocaleString("en-US")} tokens` },
		{ label: "License", value: model.license },
		{ label: "Purpose", value: model.modelType },
	];
	const capabilities = capabilityBadgeDefinitions.filter(({ id }) => model.capabilities[id]);

	return (
		<section className="flex w-full flex-col gap-4" aria-labelledby="model-details-title">
			<h2 id="model-details-title" className="text-sm font-medium">
				Details
			</h2>
			<p
				className="text-muted-foreground leading-relaxed"
				data-qa-id="model-catalog-details-content"
			>
				{model.description}
			</p>
			<dl className="grid grid-cols-2 gap-x-6 gap-y-4" data-qa-id="model-catalog-metadata">
				{details.map((detail) => (
					<div key={detail.label} className="flex min-w-0 flex-col gap-1">
						<dt className="text-muted-foreground text-xs">{detail.label}</dt>
						<dd className="font-medium break-words">{detail.value}</dd>
					</div>
				))}
				<div className="col-span-2 flex min-w-0 flex-col gap-2">
					<dt className="text-muted-foreground text-xs">Capabilities</dt>
					<dd className="flex flex-wrap gap-2">
						{capabilities.length > 0 ? (
							capabilities.map(({ id, label, icon: Icon }) => (
								<Badge key={id} variant="secondary">
									<Icon data-icon="inline-start" aria-hidden="true" />
									{label}
								</Badge>
							))
						) : (
							<span className="text-muted-foreground">None listed</span>
						)}
					</dd>
				</div>
			</dl>
		</section>
	);
}

export function ModelDetailPane({
	model,
	hardware,
	downloads,
	addedCatalogArtifacts,
	onStartDownload,
	onCancelDownload,
	onDeleteModel,
}: {
	model: ModelCatalogEntry;
	hardware: LocalInferenceHardwareProfile | undefined;
	downloads: readonly ModelDownload[];
	addedCatalogArtifacts: ReadonlyMap<string, LocalModel>;
	onStartDownload: (identity: DownloadIdentity) => Promise<ModelDownload>;
	onCancelDownload: (identity: DownloadIdentity) => Promise<ModelDownload>;
	onDeleteModel: (model: LocalModel) => void;
}) {
	return (
		<div className="flex flex-col gap-6" data-qa-id="model-catalog-detail-pane">
			<div className="contents" data-qa-id={`model-catalog-detail-${model.id}`}>
				<ModelDownloadSection
					key={model.id}
					model={model}
					hardware={hardware}
					downloads={downloads}
					addedCatalogArtifacts={addedCatalogArtifacts}
					onStart={onStartDownload}
					onCancel={onCancelDownload}
					onDelete={onDeleteModel}
				/>
				<ModelDetailsSection model={model} />
			</div>
		</div>
	);
}
