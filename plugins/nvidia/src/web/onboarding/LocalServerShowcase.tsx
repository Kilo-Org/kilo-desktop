import { CheckIcon, StarIcon } from "lucide-react";

import type { ModelCatalogEntry } from "@kilo-desktop/plugin-local-inference/contracts";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";

/** Schematic preview of selecting the model under Local Model Server in chat. */
export function LocalServerShowcase({ model }: { readonly model: ModelCatalogEntry | null }) {
	return (
		<figure className="pointer-events-none flex flex-col items-center gap-8 select-none">
			<div className="border-border/70 bg-card flex w-full max-w-88 overflow-hidden rounded-2xl border shadow-sm">
				<div className="border-border/50 bg-background/50 flex shrink-0 flex-col items-center gap-1.5 border-r p-1.5">
					<span className="text-muted-foreground/45 grid size-8 place-items-center">
						<StarIcon className="size-4 fill-current" aria-hidden="true" />
					</span>
					<div className="border-border/60 w-5 border-b" />
					<span className="text-muted-foreground/45 grid size-8 place-items-center">
						<ProviderIcon provider="kilo" size={16} />
					</span>
					<span className="bg-foreground/10 text-foreground grid size-8 place-items-center rounded-lg">
						<ProviderIcon provider="local" size={16} />
					</span>
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
					<span className="text-muted-foreground px-2 text-xs font-medium">Local Model Server</span>
					<div className="bg-foreground/6 flex items-center gap-2.5 rounded-xl px-2.5 py-2">
						<div className="flex min-w-0 flex-1 flex-col gap-1">
							<span className="truncate text-sm font-medium">{model?.name ?? "Local model"}</span>
							<span className="text-muted-foreground flex items-center gap-1.5 text-xs">
								<ProviderIcon provider="nvidia" variant="color" size={14} />
								Runs on your NVIDIA GPU
							</span>
						</div>
						<CheckIcon className="text-primary-ink size-3.5 shrink-0" aria-hidden="true" />
					</div>
					<div className="flex flex-col gap-1.5 px-2.5 pt-1 pb-0.5" aria-hidden="true">
						<span className="bg-foreground/10 h-1.5 w-2/3 rounded-full" />
						<span className="bg-foreground/6 h-1.5 w-2/5 rounded-full" />
					</div>
				</div>
			</div>
			<figcaption className="text-muted-foreground text-center text-xs">
				The model runs on your computer, with no usage fees.
			</figcaption>
		</figure>
	);
}
