import { describe, expect, it } from "vitest";

import { LOOPBACK_HOST, loopbackOrigin } from "./loopback-origin";

describe("loopbackOrigin", () => {
	it.each([
		[
			"base URL with port and path",
			`http://${LOOPBACK_HOST}:42000/v1`,
			`http://${LOOPBACK_HOST}:42000`,
		],
		[
			"base URL with port, path, and query",
			`http://${LOOPBACK_HOST}:42000/v1/chat?foo=1`,
			`http://${LOOPBACK_HOST}:42000`,
		],
		["bare loopback origin", `http://${LOOPBACK_HOST}`, `http://${LOOPBACK_HOST}`],
	])("extracts the origin for %s", (_name, input, expected) => {
		expect(loopbackOrigin(input)).toBe(expected);
	});

	it.each([
		["undefined", undefined],
		["null", null],
		["number", 42_000],
		["empty string", ""],
		["malformed URL", "not a url"],
		["https on loopback", `https://${LOOPBACK_HOST}:42000/v1`],
		["localhost instead of 127.0.0.1", "http://localhost:42000/v1"],
		["IPv6 loopback", "http://[::1]:42000/v1"],
		["LAN IP", "http://192.168.1.10:42000/v1"],
		["external host", "https://attacker.example/v1"],
	])("returns undefined for %s", (_name, input) => {
		expect(loopbackOrigin(input)).toBeUndefined();
	});
});
