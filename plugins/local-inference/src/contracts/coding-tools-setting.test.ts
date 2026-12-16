import { describe, expect, it } from "vitest";

import { codingToolsSettingKey, parseCodingToolsSettingKey } from "./index";

describe("a model's coding tools setting key", () => {
	it("round-trips model ids that contain dots and slashes", () => {
		const key = codingToolsSettingKey("org/qwen-3.5.gguf");

		expect(key).toBe("kilo.local-inference/model.org/qwen-3.5.gguf.coding-tools");
		expect(parseCodingToolsSettingKey(key)).toBe("org/qwen-3.5.gguf");
	});

	it("ignores other settings and missing values", () => {
		expect(parseCodingToolsSettingKey("kilo.shell/theme")).toBeNull();
		expect(parseCodingToolsSettingKey("kilo.local-inference/model..coding-tools")).toBeNull();
		expect(parseCodingToolsSettingKey(undefined)).toBeNull();
	});
});
