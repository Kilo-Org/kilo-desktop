import { describe, expect, it } from "vitest";

import { localEndpointScope } from "./local-endpoint";

describe("localEndpointScope", () => {
	it("classifies loopback endpoints as machine", () => {
		for (const url of [
			"http://localhost:1234/v1",
			"http://app.localhost/v1",
			"http://localhost.localdomain/v1",
			"http://127.0.0.1:1234/v1",
			"http://127.255.0.1/v1",
			"http://0.0.0.0:8080/v1",
			"http://[::1]:1234/v1",
			"http://[::]:8080/v1",
			"http://[::ffff:127.0.0.1]/v1",
			"http://localhost.:1234/v1",
		]) {
			expect(localEndpointScope(url), url).toBe("machine");
		}
	});

	it("classifies private and local-network endpoints as lan", () => {
		for (const url of [
			"http://10.0.0.1/v1",
			"http://10.255.255.255/v1",
			"http://172.16.0.1/v1",
			"http://172.31.255.255/v1",
			"http://192.168.1.20:8000/v1",
			"http://169.254.1.1/v1",
			"http://100.64.0.1/v1",
			"http://100.127.255.255/v1",
			"http://[fc00::1]/v1",
			"http://[fd12::1]/v1",
			"http://[fe80::1]/v1",
			"http://[febf::1]/v1",
			"http://mybox.local:11434/v1",
			"http://mybox.local./v1",
			"http://host.docker.internal/v1",
			"http://host.docker.internal./v1",
			"http://gateway.docker.internal/v1",
			"http://gateway.docker.internal./v1",
			"http://[::ffff:192.168.1.20]/v1",
		]) {
			expect(localEndpointScope(url), url).toBe("lan");
		}
	});

	it("leaves public addresses and ordinary domains unclassified", () => {
		for (const url of [
			"https://api.example.com/v1",
			"https://8.8.8.8/v1",
			"http://172.15.0.1/v1",
			"http://172.32.0.1/v1",
			"http://100.128.0.1/v1",
			"http://100.63.255.255/v1",
			"http://192.169.1.1/v1",
			"http://[fec0::1]/v1",
			"http://[::ffff:8.8.8.8]/v1",
		]) {
			expect(localEndpointScope(url), url).toBeUndefined();
		}
	});

	it("returns undefined for empty, invalid, non-http(s) and unresolved values", () => {
		for (const url of [
			undefined,
			"",
			"not a url",
			"ftp://127.0.0.1/v1",
			"file:///tmp/v1",
			"http://{env:LMSTUDIO_URL}/v1",
		]) {
			expect(localEndpointScope(url), String(url)).toBeUndefined();
		}
	});
});
