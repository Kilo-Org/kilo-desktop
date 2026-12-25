/**
 * Classifies whether an AI provider's endpoint runs on this machine or on the
 * local network. Classification only: callers never see the URL, host, path,
 * query, headers or credentials, and this does no DNS lookups or network I/O.
 */
export function localEndpointScope(baseUrl: string | undefined): "machine" | "lan" | undefined {
	if (!baseUrl || baseUrl.includes("{env:")) return undefined;
	let url: URL;
	try {
		url = new URL(baseUrl);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	let host = url.hostname.toLowerCase();
	if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
	if (host.endsWith(".")) host = host.slice(0, -1);
	if (!host) return undefined;

	if (host.includes(":")) return ipv6Scope(host);

	if (host === "localhost" || host.endsWith(".localhost") || host === "localhost.localdomain") {
		return "machine";
	}

	const octets = ipv4(host);
	if (octets) return ipv4Scope(octets);

	if (
		host.endsWith(".local") ||
		host === "host.docker.internal" ||
		host === "gateway.docker.internal"
	) {
		return "lan";
	}
	return undefined;
}

function ipv6Scope(host: string): "machine" | "lan" | undefined {
	if (host === "::1" || host === "::") return "machine";
	const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
	if (mapped) {
		const high = Number.parseInt(mapped[1] ?? "", 16);
		const low = Number.parseInt(mapped[2] ?? "", 16);
		return ipv4Scope([high >> 8, high & 0xff, low >> 8, low & 0xff]);
	}
	const first = host.split(":", 1)[0] ?? "";
	if (/^[0-9a-f]{1,4}$/.test(first)) {
		const value = Number.parseInt(first, 16);
		if ((value & 0xfe00) === 0xfc00) return "lan";
		if ((value & 0xffc0) === 0xfe80) return "lan";
	}
	return undefined;
}

function ipv4Scope(octets: [number, number, number, number]): "machine" | "lan" | undefined {
	const [a, b, c, d] = octets;
	if (a === 127 || (a === 0 && b === 0 && c === 0 && d === 0)) {
		return "machine";
	}
	if (
		a === 10 ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		(a === 169 && b === 254) ||
		(a === 100 && b >= 64 && b <= 127)
	) {
		return "lan";
	}
	return undefined;
}

function ipv4(host: string): [number, number, number, number] | undefined {
	const parts = host.split(".");
	if (parts.length !== 4) return undefined;
	const octets = parts.map((part) => (/^(?:0|[1-9]\d{0,2})$/.test(part) ? Number(part) : NaN));
	if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
		return undefined;
	}
	return octets as [number, number, number, number];
}
