/*
 * Which files the composer takes and how they go on the wire, as Kilo's own
 * clients do (`attachmentMime` and `ACCEPTED_FILE_TYPES` in its app): exact
 * image types and PDFs pass through, text-like files become `text/plain`
 * (the server inlines only that as readable text) and other binaries are
 * refused.
 */

/** The file picker's accept list, with extension entries for source files whose browser MIME type is empty. */
export const ATTACHMENT_ACCEPT = [
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"application/pdf",
	"text/*",
	"application/json",
	"application/ld+json",
	"application/toml",
	"application/x-toml",
	"application/x-yaml",
	"application/xml",
	"application/yaml",
	".c",
	".cc",
	".cjs",
	".conf",
	".cpp",
	".css",
	".csv",
	".cts",
	".env",
	".go",
	".gql",
	".graphql",
	".h",
	".hh",
	".hpp",
	".htm",
	".html",
	".ini",
	".java",
	".js",
	".json",
	".jsx",
	".log",
	".md",
	".mdx",
	".mjs",
	".mts",
	".py",
	".rb",
	".rs",
	".sass",
	".scss",
	".sh",
	".sql",
	".toml",
	".ts",
	".tsx",
	".txt",
	".xml",
	".yaml",
	".yml",
	".zsh",
].join(",");

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const IMAGE_EXTENSIONS = new Map([
	["gif", "image/gif"],
	["jpeg", "image/jpeg"],
	["jpg", "image/jpeg"],
	["png", "image/png"],
	["webp", "image/webp"],
]);

const TEXT_MIMES = new Set([
	"application/json",
	"application/ld+json",
	"application/toml",
	"application/x-toml",
	"application/x-yaml",
	"application/xml",
	"application/yaml",
]);

/** How much of a file is sniffed to tell text from binary. */
const SAMPLE_BYTES = 4096;

const baseType = (type: string) => type.split(";", 1)[0]?.trim().toLowerCase() ?? "";

const extensionOf = (name: string) => {
	const dot = name.lastIndexOf(".");
	return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
};

const isTextMime = (type: string) =>
	type.startsWith("text/") ||
	TEXT_MIMES.has(type) ||
	type.endsWith("+json") ||
	type.endsWith("+xml");

const looksLikeText = (bytes: Uint8Array) => {
	if (bytes.length === 0) return true;
	let control = 0;
	for (const byte of bytes) {
		if (byte === 0) return false;
		if (byte < 9 || (byte > 13 && byte < 32)) control += 1;
	}
	return control / bytes.length <= 0.3;
};

export const isImageMime = (mime: string) => IMAGE_MIMES.has(mime);

/** The MIME type the file is sent with; undefined when it is neither an image, a PDF nor readable text. */
export async function attachmentMime(file: File): Promise<string | undefined> {
	const type = baseType(file.type);
	if (IMAGE_MIMES.has(type) || type === "application/pdf") return type;
	const extension = extensionOf(file.name);
	const fallback =
		IMAGE_EXTENSIONS.get(extension) ?? (extension === "pdf" ? "application/pdf" : undefined);
	if ((!type || type === "application/octet-stream") && fallback) return fallback;
	if (type && isTextMime(type)) return "text/plain";
	const bytes = new Uint8Array(await file.slice(0, SAMPLE_BYTES).arrayBuffer());
	return looksLikeText(bytes) ? "text/plain" : undefined;
}

/** Bytes per `String.fromCharCode` call, under engines' argument limits. */
const BASE64_CHUNK = 0x8000;

/** The file as a base64 data URL with `mime` as its media type (the one it is sent with). */
export async function readDataUrl(file: Blob, mime: string): Promise<string> {
	const bytes = new Uint8Array(await file.arrayBuffer());
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
	}
	return `data:${mime};base64,${btoa(binary)}`;
}
