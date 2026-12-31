const maxBytes = 64 * 1024;
const types = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
// Only Slack's own image host. Default pictures can come from Gravatar, a third party.
const hosted =
	/^https:\/\/avatars\.slack-edge\.com\/[\w/-]+_(?:original|\d+)\.(?:png|jpe?g|gif|webp)$/;

/** The page can't load remote images, so main inlines a small copy of the photo. */
export async function slackPhoto(
	url: string | undefined,
	fetcher: typeof fetch,
	signal: AbortSignal,
): Promise<string | undefined> {
	if (!url || !hosted.test(url)) return undefined;
	const response = await fetcher(url.replace(/_(?:original|\d+)(?=\.\w+$)/, "_72"), {
		credentials: "omit",
		redirect: "error",
		signal,
	});
	const type = response.headers.get("content-type")?.split(";", 1)[0]?.trim() ?? "";
	if (!response.ok || !response.body || !types.has(type)) return undefined;
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
		size += chunk.byteLength;
		if (size > maxBytes) return undefined;
		chunks.push(chunk);
	}
	return `data:${type};base64,${Buffer.concat(chunks).toString("base64")}`;
}
