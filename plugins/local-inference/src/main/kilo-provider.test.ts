import { describe, expect, it } from "vitest";

import { LLAMA_API_KEY_ENV, LLAMA_BASE_URL_ENV } from "./integrations/kilo-constants";
import { createKiloProvider } from "./kilo-provider";

describe("createKiloProvider", () => {
	it("publishes the loopback proxy origin alongside the API key", async () => {
		const { kilo, source } = createKiloProvider(() => "secret-key");

		await kilo.kiloService.providerConfig.set("src", "provider", {
			options: { baseURL: "http://127.0.0.1:42000/v1" },
		});

		expect(source.read()?.env).toEqual({
			[LLAMA_API_KEY_ENV]: "secret-key",
			[LLAMA_BASE_URL_ENV]: "http://127.0.0.1:42000",
		});
	});

	it.each([
		["an external host", "https://attacker.example/v1"],
		["a LAN IP", "http://192.168.1.10:42000/v1"],
		["localhost instead of 127.0.0.1", "http://localhost:42000/v1"],
		["https on loopback", "https://127.0.0.1:42000/v1"],
	])("omits the base-URL env var for %s", async (_name, baseURL) => {
		const { kilo, source } = createKiloProvider(() => "secret-key");

		await kilo.kiloService.providerConfig.set("src", "provider", {
			options: { baseURL },
		});

		expect(source.read()?.env).toEqual({
			[LLAMA_API_KEY_ENV]: "secret-key",
		});
	});
});
