import type { ServerConnection } from "./custom-provider";

/** The contract's limit for one `detectCustomModelContext` request. */
export const DETECT_MODELS_MAX = 1_000;

type DetectContext = (input: ServerConnection & { readonly modelIds: string[] }) => Promise<{
	contextWindows: Record<string, number>;
}>;

/**
 * Asks for the rows' contexts in batches the contract allows, merging the
 * answers. A failed batch leaves its models unknown; the others keep theirs.
 */
export async function detectContextWindows(
	detect: DetectContext,
	connection: ServerConnection,
	modelIds: readonly string[],
): Promise<Map<string, number>> {
	const found = new Map<string, number>();
	const askFrom = async (start: number): Promise<void> => {
		if (start >= modelIds.length) return;
		const batch = modelIds.slice(start, start + DETECT_MODELS_MAX);
		const { contextWindows } = await detect({ ...connection, modelIds: batch }).catch(() => ({
			contextWindows: {} as Record<string, number>,
		}));
		for (const [modelId, context] of Object.entries(contextWindows)) {
			found.set(modelId, context);
		}
		await askFrom(start + DETECT_MODELS_MAX);
	};
	await askFrom(0);
	return found;
}
