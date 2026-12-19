export interface MessageActionDestination {
	readonly id: string;
	readonly url: string;
}

/** Only the global connections and tools declared by the selected action. */
export interface MessageActionMcp {
	destinations(): Promise<MessageActionDestination[]>;
	call(
		destination: MessageActionDestination,
		name: string,
		args: Record<string, unknown>,
	): Promise<unknown>;
}
