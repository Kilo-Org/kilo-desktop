/** Folder under the app's data directory that holds unscoped chat folders. */
export const UNSCOPED_CHAT_DIRECTORY_NAME = "chats";

/** Prefix of an unscoped chat folder inside `UNSCOPED_CHAT_DIRECTORY_NAME`. */
export const UNSCOPED_CHAT_SESSION_PREFIX = "session-";

/**
 * True for the internal scratch folder a chat created without a directory runs in:
 * `chats/session-<random>` under the app's data folder.
 */
export function isUnscopedChatDirectory(directory: string): boolean {
	const segments = directory.replace(/[\\/]+$/, "").split(/[\\/]/);
	return (
		segments.at(-2) === UNSCOPED_CHAT_DIRECTORY_NAME &&
		segments.at(-1)?.startsWith(UNSCOPED_CHAT_SESSION_PREFIX) === true
	);
}
