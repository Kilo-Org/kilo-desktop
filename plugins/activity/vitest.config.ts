import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { createCoverageConfig } from "../../vitest.coverage.shared.mjs";

export default defineConfig({
	cacheDir: fileURLToPath(new URL(".vitest/cache", import.meta.url)),
	test: {
		coverage: { ...createCoverageConfig(["src/test/**"]), include: ["src/**"] },
		projects: [
			{
				test: {
					name: "unit",
					include: ["src/**/*.test.ts"],
					exclude: ["src/**/*.integration.test.ts"],
				},
			},
			{
				test: {
					name: "integration",
					include: ["src/**/*.integration.test.ts"],
					fileParallelism: false,
				},
			},
			{
				plugins: [
					react({ compiler: true, exclude: [/\/node_modules\//, /\/\.vitest\//] }),
					tailwindcss(),
				],
				resolve: { dedupe: ["react", "react-dom"] },
				test: {
					name: "browser",
					include: ["src/web/**/*.browser.test.tsx"],
					setupFiles: ["src/test/setup.ts"],
					browser: {
						enabled: true,
						headless: true,
						provider: playwright(),
						instances: [{ browser: "chromium" }],
						locators: { testIdAttribute: "data-qa-id" },
						screenshotDirectory: ".vitest/screenshots",
					},
				},
			},
		],
	},
});
