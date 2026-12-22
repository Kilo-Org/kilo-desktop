import type { GuestPlugin } from "@kilo-desktop/plugin-shell/testing";

import manifest from "../../plugin.json";
import { DEVELOPER_DEFINITIONS } from "../contracts";
import { developerWebEntry } from "../web";

/** The real `kilo.developer` plugin for tests of plugins that contribute to it. */
export const developer: GuestPlugin = {
	manifest,
	definitions: DEVELOPER_DEFINITIONS,
	web: developerWebEntry,
};
