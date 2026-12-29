import { isKiloModelRef } from "../selection/model-catalog";

export interface TurnMetadata {
	readonly agent: string | undefined;
	readonly model: { providerID: string; modelID: string } | undefined;
}

/** The agent and model Kilo recorded for a turn. */
export function turnMetadata(metadata: { custom?: unknown } | undefined): TurnMetadata {
	const custom = metadata?.custom as
		| {
				modelID?: unknown;
				providerID?: unknown;
				opencode?: { originalMessage?: { agent?: unknown } };
		  }
		| undefined;
	const agent = custom?.opencode?.originalMessage?.agent;
	const model = { providerID: custom?.providerID, modelID: custom?.modelID };
	return {
		agent: typeof agent === "string" ? agent : undefined,
		model: isKiloModelRef(model) ? model : undefined,
	};
}
