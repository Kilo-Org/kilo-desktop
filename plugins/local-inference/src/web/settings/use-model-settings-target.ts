import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import { parseCodingToolsSettingKey } from "../../contracts/index";

/**
 * The model whose "Coding tools and instructions" switch Settings was opened
 * to (`?setting=<codingToolsSettingKey>` on the window's route), or null. The
 * shell drops the parameter once the switch is reached, so it is only read.
 */
export function useModelSettingsTarget(): string | null {
	const windowId = useKernel().window.id;
	const setting = useDomainObjectState(
		Navigation,
		(state) => state.windows[windowId]?.search["setting"],
	);
	return parseCodingToolsSettingKey(setting);
}
