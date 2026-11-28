/** A v2 event as the stream delivers it (`/api/event` frame). */
export interface KiloEventFrame {
	readonly id?: string | undefined;
	readonly type: string;
	readonly created?: number | undefined;
	readonly data: Readonly<Record<string, unknown>>;
	readonly metadata?: Readonly<Record<string, unknown>> | undefined;
}

/** A v2 event for the window's chat layer: the frame plus the session it is about. */
export interface KiloServerEvent extends KiloEventFrame {
	readonly sessionId: string | undefined;
	readonly location?: { readonly directory: string } | undefined;
}

/** What the server sends first on every (re)connect. */
export const SERVER_CONNECTED = "server.connected";

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

/** The session a v2 frame is about: `data.sessionID`, or a form's. */
export const sessionIdOfEvent = (data: Readonly<Record<string, unknown>>): string | undefined => {
	if (typeof data.sessionID === "string") return data.sessionID;
	const form = asRecord(data.form);
	return typeof form?.sessionID === "string" ? form.sessionID : undefined;
};

/** A v2 frame (`{ id, created, type, location, data, metadata }`) for the chat layer; null for anything else. */
export const normalizeEventFrame = (event: unknown): KiloServerEvent | null => {
	const frame = asRecord(event);
	if (!frame || typeof frame.type !== "string") return null;
	const data = asRecord(frame.data) ?? {};
	const location = asRecord(frame.location);
	return {
		type: frame.type,
		data,
		...(typeof frame.id === "string" ? { id: frame.id } : {}),
		...(typeof frame.created === "number" ? { created: frame.created } : {}),
		...(asRecord(frame.metadata) ? { metadata: frame.metadata as Record<string, unknown> } : {}),
		...(typeof location?.directory === "string"
			? { location: { directory: location.directory } }
			: {}),
		sessionId: sessionIdOfEvent(data),
	};
};
