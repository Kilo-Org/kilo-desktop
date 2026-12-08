import { test as sidemenuTest } from "./sidemenu.js";

/**
 * The side menu's negative scenarios, in an app of their own: they delete the
 * last session, remove workspaces and leave duplicate titles behind, which the
 * other side menu specs' lists would contradict.
 */
export const test = sidemenuTest.extend({
	appIsolationKey: "sidemenu-negative",
});

export const { expect } = test;
