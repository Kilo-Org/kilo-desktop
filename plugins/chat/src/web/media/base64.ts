/** Bytes per `String.fromCharCode` call, under engines' argument limits. */
const CHUNK = 0x8000;

/** The bytes as base64. */
export function bytesToBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let offset = 0; offset < bytes.length; offset += CHUNK) {
		binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
	}
	return btoa(binary);
}
