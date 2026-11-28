import { escapeHtml } from "@pierre/words/html";

import type { MarkdownRendererExtension } from "./markdown-extension.js";

const INLINE_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/iu;
const PLACEHOLDER = "#kilo-inline-image:";
const PLACEHOLDER_SRC = / src="#kilo-inline-image:([^"]*)"/u;

const ENTITIES: Readonly<Record<string, string>> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
	"&#x27;": "'",
};

function decodeAttribute(value: string): string {
	return value.replace(/&(?:amp|lt|gt|quot|#39|#x27);/gu, (entity) => ENTITIES[entity] ?? entity);
}

/**
 * Lets an image use an inline `data:image/…` source, which Words' URL check
 * drops: the CSP allows those, and an image context runs no script (not even
 * in SVG). Links keep Words' rules. Words checks every URL a transform
 * returns, so the source passes the check as a fragment placeholder and the
 * `img` hook, which runs after it, puts the data URL back.
 */
export const INLINE_DATA_IMAGES: MarkdownRendererExtension = {
	urlTransform: (url, key) => (key === "src" && INLINE_IMAGE.test(url) ? PLACEHOLDER + url : url),
	components: {
		img: (html) =>
			html.replace(PLACEHOLDER_SRC, (_match, encoded: string) => {
				const url = decodeAttribute(encoded);
				return INLINE_IMAGE.test(url) ? ` src="${escapeHtml(url)}"` : "";
			}),
	},
};
