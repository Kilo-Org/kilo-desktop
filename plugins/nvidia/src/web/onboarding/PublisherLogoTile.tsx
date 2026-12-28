import { ModelPublisherIcon } from "@kilo-desktop/ui/components/model-publisher-icon";

/** White in both themes: brand colours such as Qwen's dark blue disappear on a dark tile. */
export function PublisherLogoTile({ publisher }: { readonly publisher: string }) {
	return (
		<span className="border-border grid size-8 shrink-0 place-items-center rounded-lg border bg-white">
			<ModelPublisherIcon publisher={publisher} size="lg" className="text-black" />
		</span>
	);
}
