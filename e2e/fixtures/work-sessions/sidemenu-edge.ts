import { test as sidemenuTest } from "./sidemenu.js";

/**
 * The side menu's edge cases, in an app of their own: they seed dozens of
 * workspaces, a long archived history and several same-titled sessions, which
 * every other side menu spec's list would trip over.
 */
export const test = sidemenuTest.extend({
	appIsolationKey: "sidemenu-edge",
});

export const { expect } = test;
