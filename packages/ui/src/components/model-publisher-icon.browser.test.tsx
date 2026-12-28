import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { getPublisherDisplayName, ModelPublisherIcon } from "./model-publisher-icon.js";

afterEach(cleanup);

describe("ModelPublisherIcon", () => {
	it("draws a known publisher's logo however its name is written", () => {
		const { container } = render(
			<>
				<ModelPublisherIcon publisher="qwen" size="xl" />
				<ModelPublisherIcon publisher="deepseek-ai" />
			</>,
		);

		expect(container.querySelectorAll("svg")).toHaveLength(2);
		expect(getPublisherDisplayName("qwen")).toBe("Qwen");
		expect(getPublisherDisplayName("deepseek-ai")).toBe("DeepSeek");
	});

	it("falls back to initials for a publisher without a logo", () => {
		const { container } = render(
			<>
				<ModelPublisherIcon publisher="Acme Labs" />
				<ModelPublisherIcon publisher="unknown" />
			</>,
		);

		expect(container.querySelector("svg")).toBeNull();
		expect(container.textContent).toBe("ALUN");
		expect(getPublisherDisplayName("Acme Labs")).toBe("Acme Labs");
	});
});
