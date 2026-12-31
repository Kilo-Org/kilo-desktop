import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	ModelPreferences,
	type ModelPreferencesState,
	type ModelRef,
} from "@kilo-desktop/plugin-core/contracts";

import { toKiloModelRef, type KiloModelRef } from "./model-catalog";
import { favoriteKeySet } from "./model-favorites";

const NO_FAVORITES: readonly ModelRef[] = [];
const selectFavorites = (state: ModelPreferencesState) => state.favorites;

/** Favourite models, kept in kilo.core's model preferences so every window shares them. */
export function useModelFavorites() {
	const preferences = useDomainObject(ModelPreferences);
	const favorites = useDomainObjectState(ModelPreferences, selectFavorites) ?? NO_FAVORITES;
	const favoriteIds = favoriteKeySet(favorites.map(toKiloModelRef));
	const toggleFavorite = (target: KiloModelRef) => {
		void preferences?.methods
			.setFavorite({
				aiProviderId: target.providerID,
				modelId: target.modelID,
				favorite: !favoriteIds.has(`${target.providerID}/${target.modelID}`),
			})
			.catch(() => undefined);
	};
	return { favoriteIds, toggleFavorite, hasFavorites: favorites.length > 0 };
}
