import type { PluginDefinitions } from "@kilo-desktop/kernel";

/**
 * kilo.nvidia's public surface. It owns no domain objects or extension
 * points: it fills kilo.local-inference's `model-catalog` with NVIDIA's
 * recommended GGUF models (from NVIDIA's local inference recipes) and
 * `launch-recipe` with each recipe's llama.cpp flags and sampling, and adds
 * an onboarding step to kilo.shell that installs the best coding model.
 */
export const NVIDIA_PLUGIN_ID = "kilo.nvidia";

/** Its `kilo.local-inference/model-catalog` contribution id. */
export const NVIDIA_MODEL_CATALOG = "nvidia-models";

/** The catalog's `source` key in `model-catalogs` state and downloads. */
export const NVIDIA_MODEL_CATALOG_SOURCE = `${NVIDIA_PLUGIN_ID}/${NVIDIA_MODEL_CATALOG}`;

/** Its `kilo.local-inference/launch-recipe` contribution id. */
export const NVIDIA_LAUNCH_RECIPES = "nvidia-recipes";

/** Its `kilo.shell/onboarding-step` contribution id. */
export const NVIDIA_ONBOARDING_STEP = "recommended-model";

/** The flag that turns the NVIDIA catalog and its recipes on (off by default). */
export const NVIDIA_MODELS_FLAG = "nvidia-models";

/** Context key: true when this machine can run NVIDIA's native llama.cpp recipes. */
export const NVIDIA_SUPPORTED_KEY = `${NVIDIA_PLUGIN_ID}/supported`;

export const NVIDIA_DEFINITIONS: PluginDefinitions = {};
