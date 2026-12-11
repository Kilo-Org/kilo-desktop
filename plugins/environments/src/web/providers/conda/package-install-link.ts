import {
	channelSchema,
	ENVIRONMENTS_TELEMETRY_EVENTS,
	matchSpecSchema,
	PACKAGE_INSTALL_DEEP_LINK,
	repodataPackageNameSchema,
} from "../../../contracts/index";

/**
 * A web page's package install link
 * (`kilo-desktop://packages/install?package=…`), as kilo.shell hands it to
 * the settings page: the action as `packageAction`, the rest as search
 * parameters. `package` is one name or a comma-separated list
 * (`matplotlib,pandas=2.2.3,scipy`); `version` pins a single package. The
 * link comes from a web page, so everything in it is checked before it
 * reaches conda.
 */
export type PackageInstallLink =
	| {
			readonly kind: "install";
			/** In the link's order; never empty, and no name twice. */
			readonly packages: readonly LinkedPackage[];
			/** One channel for every package. */
			readonly channel?: string;
			readonly source?: string;
	  }
	| {
			readonly kind: "invalid";
			readonly reason: PackageInstallLinkRejection;
			readonly source?: string;
	  };

export interface LinkedPackage {
	readonly name: string;
	readonly version?: string;
	/** What to install: `name`, or `name=version`. */
	readonly spec: string;
}

export type PackageInstallLinkRejection =
	| "unsupported-action"
	| "missing-package"
	| "too-many-packages"
	| "duplicate-package"
	| "invalid-package"
	| "invalid-version"
	| "invalid-channel";

/**
 * Not a URL limit: few enough that the person can review the list in one
 * dialog, and a web page cannot queue an arbitrarily large solve.
 */
const MAX_LINKED_PACKAGES = 20;

const LINK_PARAMS = [PACKAGE_INSTALL_DEEP_LINK.pathParam, ...PACKAGE_INSTALL_DEEP_LINK.query];

/** A plain conda package name: no version, build, channel or namespace. */
const PACKAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;

/** A single exact version (`1.26.4`, `1!2.0+cpu`): no operators, globs or whitespace. */
const EXACT_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+!]*$/;

/** conda's MatchSpec reads a spec with this ending as a package file path, not a package. */
const PACKAGE_FILE = /\.(?:conda|tar\.bz2)$/i;

/** A named channel, optionally with a label: `conda-forge`, `defaults`, `bioconda/label/dev`. */
const NAMED_CHANNEL = /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*$/;

/**
 * Printable ASCII, so a URL channel the dialog shows reads the same as the
 * one conda gets: no invisible or look-alike characters.
 */
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * A link's `main` stands for conda's default channels (the linking page says
 * `conda install <name>`). conda reads a bare `main` as `<channel_alias>/main`,
 * and `pkgs/main` only names Anaconda's main while `default_channels` is
 * unchanged: with Anaconda's commercial repository configured, conda looks for
 * `pkgs/main` under `channel_alias`, where it does not exist.
 */
const LINK_CHANNEL_ALIASES: Readonly<Record<string, string>> = { main: "defaults" };

/** The sources telemetry reports by name; any other is `other`. */
const KNOWN_SOURCES = new Set(["dot-org"]);

/** Reads an install link from the window's search; null when the search holds none. */
export function readPackageInstallLink(
	search: Readonly<Record<string, string>>,
): PackageInstallLink | null {
	if (!LINK_PARAMS.some((name) => search[name] !== undefined)) return null;

	const source = optional(search["source"]);
	const invalid = (reason: PackageInstallLinkRejection): PackageInstallLink => ({
		kind: "invalid",
		reason,
		...(source ? { source } : {}),
	});

	if (search[PACKAGE_INSTALL_DEEP_LINK.pathParam] !== "install")
		return invalid("unsupported-action");

	const list = optional(search["package"]);
	if (!list) return invalid("missing-package");
	const entries = list.split(",").map((entry) => entry.trim());
	if (entries.length > MAX_LINKED_PACKAGES) return invalid("too-many-packages");

	const versionParam = optional(search["version"]);
	if (versionParam && (entries.length > 1 || entries[0]!.includes("="))) {
		return invalid("invalid-version");
	}

	const packages: LinkedPackage[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const parsed = readPackageEntry(entry, versionParam);
		if (typeof parsed === "string") return invalid(parsed);
		// conda compares package names without case.
		const key = parsed.name.toLowerCase();
		if (seen.has(key)) return invalid("duplicate-package");
		seen.add(key);
		packages.push(parsed);
	}

	const requested = optional(search["channel"]);
	const channel =
		requested && Object.hasOwn(LINK_CHANNEL_ALIASES, requested)
			? LINK_CHANNEL_ALIASES[requested]
			: requested;
	if (channel && !isWebLinkChannel(channel)) return invalid("invalid-channel");

	return {
		kind: "install",
		packages,
		...(channel ? { channel } : {}),
		...(source ? { source } : {}),
	};
}

/** The telemetry event for a link: counts, booleans and codes only, never a package or channel. */
export function packageInstallLinkTelemetry(link: PackageInstallLink): {
	event: string;
	data: Record<string, unknown>;
} {
	const source = !link.source ? "none" : KNOWN_SOURCES.has(link.source) ? link.source : "other";
	if (link.kind === "invalid") {
		return {
			event: ENVIRONMENTS_TELEMETRY_EVENTS.packageInstallLinkRejected,
			data: { reason: link.reason, source },
		};
	}
	return {
		event: ENVIRONMENTS_TELEMETRY_EVENTS.packageInstallLinkReceived,
		data: {
			packageCount: link.packages.length,
			hasVersion: link.packages.some((pkg) => pkg.version !== undefined),
			hasChannel: link.channel !== undefined,
			source,
		},
	};
}

/** One `name` or `name=version` entry of the list; `version` applies to an entry without one. */
function readPackageEntry(
	entry: string,
	version: string | undefined,
): LinkedPackage | PackageInstallLinkRejection {
	const separator = entry.indexOf("=");
	const name = separator === -1 ? entry : entry.slice(0, separator);
	const pinned = separator === -1 ? version : entry.slice(separator + 1);
	if (!isPackageName(name)) return "invalid-package";
	if (pinned === undefined) return { name, spec: name };
	if (!isExactVersion(pinned)) return "invalid-version";
	const spec = `${name}=${pinned}`;
	if (!matchSpecSchema.safeParse(spec).success) return "invalid-version";
	return { name, version: pinned, spec };
}

function optional(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

function isPackageName(name: string): boolean {
	return (
		PACKAGE_NAME.test(name) &&
		!PACKAGE_FILE.test(name) &&
		repodataPackageNameSchema.safeParse(name).success &&
		matchSpecSchema.safeParse(name).success
	);
}

function isExactVersion(version: string): boolean {
	return EXACT_VERSION.test(version) && !PACKAGE_FILE.test(version);
}

/**
 * A named channel or an http(s) URL: never a channel on this device, which a
 * web page must not point conda at. Only these forms are accepted because
 * conda reads many others as local (`file:`, `~`, relative, drive and UNC
 * paths such as `\\server\share`).
 */
function isWebLinkChannel(channel: string): boolean {
	if (!channelSchema.safeParse(channel).success) return false;
	if (NAMED_CHANNEL.test(channel)) return true;
	return /^https?:\/\//i.test(channel) && PRINTABLE_ASCII.test(channel) && !channel.includes("\\");
}
