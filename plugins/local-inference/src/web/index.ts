import { definePlugin } from "@kilo-desktop/kernel";
import {
	Composer,
	ComposerBanner,
	ModelSource,
	TranscriptItem,
} from "@kilo-desktop/plugin-chat/contracts";
import { Models } from "@kilo-desktop/plugin-core/contracts";
import { Navigation, SettingsSection, StatusBarItem } from "@kilo-desktop/plugin-shell/contracts";
import { ServerIcon } from "lucide-react";

import {
	CHAT_DOWNLOADS_TRANSCRIPT_ITEM,
	DOWNLOAD_PROGRESS_BANNER,
	LOCAL_MODEL_SERVER_CONTRIBUTION,
	LOCAL_MODEL_SERVER_SETTINGS_SECTION,
	LocalModels,
	MODEL_LOADING_STATUS_ITEM,
	ModelCatalogs,
	ModelServer,
} from "../contracts/index";
import { createLocalModelChatDownloadItem } from "./LocalModelChatDownloadItem";
import { createLocalModelDownloadBanner } from "./LocalModelDownloadBanner";
import { createLocalModelLoadingToast } from "./LocalModelLoadingToast";
import { localModelSource } from "./model-source";
import { PickerDownloadTracker } from "./PickerDownloadTracker";
import { LocalModelServerSettings } from "./settings/LocalModelServerSettings";

export { LocalModelServerSettings } from "./settings/LocalModelServerSettings";

/**
 * kilo.local-inference's renderer entry: the Local Model Server settings
 * section, the server and its downloadable catalogs in the composer's model
 * picker (`kilo.chat/model-source`), the origin-scoped download progress shelf
 * above the composer (`kilo.chat/composer-banner`), and the model-loading /
 * download-ready toast view (`kilo.shell/status-bar-item`).
 */
export const localInferenceWebEntry = definePlugin({
	register(sdk) {
		const tracker = new PickerDownloadTracker();
		sdk.extensions.implement(SettingsSection, LOCAL_MODEL_SERVER_SETTINGS_SECTION, {
			component: LocalModelServerSettings,
			icon: ServerIcon,
		});
		sdk.extensions.implement(
			ModelSource,
			LOCAL_MODEL_SERVER_CONTRIBUTION,
			localModelSource(
				() => sdk.domainObjects.get(ModelServer),
				() => sdk.domainObjects.get(ModelCatalogs),
				() => sdk.domainObjects.get(LocalModels),
				() => sdk.domainObjects.get(Models),
				() => sdk.domainObjects.get(Composer),
				() => sdk.domainObjects.get(Navigation),
				tracker,
			),
		);
		sdk.extensions.implement(ComposerBanner, DOWNLOAD_PROGRESS_BANNER, {
			Component: createLocalModelDownloadBanner(tracker),
		});
		sdk.extensions.implement(TranscriptItem, CHAT_DOWNLOADS_TRANSCRIPT_ITEM, {
			State: createLocalModelChatDownloadItem(tracker),
		});
		sdk.extensions.implement(StatusBarItem, MODEL_LOADING_STATUS_ITEM, {
			kind: "view",
			Component: createLocalModelLoadingToast(tracker),
		});
	},
});
