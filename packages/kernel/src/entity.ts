import type { QualifiedId } from "./ids";

/**
 * A domain entity other plugins point at with an {@link EntityRef}: a chat,
 * a workspace, a file. Singular, and declared by the plugin that owns the
 * concept. A collection domain object names the entity it resolves; an
 * entity with no collection (a file path, a URL) has an owner but no lookup.
 */
export interface EntityDefinition<TId extends QualifiedId = QualifiedId> {
	readonly id: TId;
	readonly description?: string;
}

export function defineEntity<TId extends QualifiedId>(definition: {
	readonly id: TId;
	readonly description?: string;
}): EntityDefinition<TId> {
	return definition;
}

/**
 * A serializable `{ type, id }` pointer to one instance of an entity, passed
 * across plugins for drag-and-drop, openers and mentions. `type` is the
 * entity id; resolves to `null` once the instance is gone.
 */
export interface EntityRef<TType extends QualifiedId = QualifiedId> {
	readonly type: TType;
	readonly id: string;
}

export function ref<TId extends QualifiedId>(
	type: EntityDefinition<TId>,
	id: string,
): EntityRef<TId> {
	return { type: type.id, id };
}

export function isRef<TId extends QualifiedId>(
	type: EntityDefinition<TId>,
	value: unknown,
): value is EntityRef<TId> {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { type?: unknown }).type === type.id &&
		typeof (value as { id?: unknown }).id === "string"
	);
}
