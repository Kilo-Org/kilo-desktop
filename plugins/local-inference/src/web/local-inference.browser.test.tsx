import { describe, expect, it, vi } from "vitest";

import type { ModelDownload } from "../contracts/index";
import { renderWithLocalInference } from "../test/local-inference-host";
import { useFollowLocalInference, useLocalInferenceQuery } from "./local-inference";

function Follower() {
	useFollowLocalInference();
	const models = useLocalInferenceQuery("listModels");
	const { data } = useLocalInferenceQuery("listDownloads");
	return (
		<p>
			{models.isSuccess ? "Models read. " : ""}
			{data?.map((entry) => `${entry.modelId} ${entry.percentage}`).join(", ")}
		</p>
	);
}

const download = (modelId: string, overrides: Partial<ModelDownload> = {}): ModelDownload => ({
	modelId,
	quantizationId: "q4",
	status: "downloading",
	transferredBytes: 0,
	totalBytes: 100,
	percentage: 0,
	...overrides,
});

describe("useFollowLocalInference", () => {
	it("reads the models again once when a download finishes, not as another progresses", async () => {
		const listModels = vi.fn(async () => []);
		const { host } = await renderWithLocalInference(<Follower />, { handlers: { listModels } });
		await vi.waitFor(() => expect(document.body.textContent).toContain("Models read."));
		expect(listModels).toHaveBeenCalledTimes(1);

		await host.emitDownload(download("done", { status: "completed", percentage: 100 }));
		await vi.waitFor(() => expect(listModels).toHaveBeenCalledTimes(2));

		await host.emitDownload(download("other", { percentage: 10 }));
		await host.emitDownload(download("other", { percentage: 20 }));
		await vi.waitFor(() => expect(document.body.textContent).toContain("other 20"));

		expect(listModels).toHaveBeenCalledTimes(2);
	});
});
