import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import type { DomainMap } from "./model";
import { MapCounts } from "./parts";

const empty: DomainMap = {
	domains: [],
	plugins: [],
	mirrors: [],
	contributions: [],
	hiddenContributions: 0,
	uses: [],
	points: [],
	feeds: [],
};

it("counts contributions to the kernel even when they are the only ones", async () => {
	render(<MapCounts map={{ ...empty, hiddenContributions: 3 }} showDomains={false} />);

	await expect
		.element(page.getByTestId("domain-map-counts"))
		.toHaveTextContent("0 contributions (and 3 to the kernel, not drawn)");
});
