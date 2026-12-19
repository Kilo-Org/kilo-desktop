/**
 * The app's scratch folders for chats started without a workspace or folder:
 * `chats/session-<random>` under its data folder (created by kilo.core).
 */
const UNSCOPED_CHAT_DIRECTORY = /(?:^|[\\/])chats[\\/]session-[^\\/]+$/;

/** True for the internal scratch folder a chat created without a directory runs in. */
export function isUnscopedChatDirectory(directory: string): boolean {
	return UNSCOPED_CHAT_DIRECTORY.test(directory.replace(/[\\/]+$/, ""));
}
