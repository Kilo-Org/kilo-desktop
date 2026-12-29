import { z } from "zod";

import {
	defineDomainObject,
	defineEntity,
	defineExtensionPoint,
	implementation,
	method,
} from "@kilo-desktop/kernel";

const nothing = z.undefined();

/** The AI provider of Kilo's own gateway. */
export const KILO_AI_PROVIDER_ID = "kilo";

/**
 * Recommended AI providers offered first in Add AI Provider (in this order) and
 * kept reconnectable in `kilo.core/ai-providers` when Kilo's `provider.list` omits them.
 */
export const POPULAR_AI_PROVIDERS = [
	{ id: "amazon-bedrock", name: "Amazon Bedrock" },
	{ id: "anthropic", name: "Anthropic" },
	{ id: "openai", name: "OpenAI" },
	{ id: "google", name: "Google" },
	{ id: "openrouter", name: "OpenRouter" },
	{ id: "vercel", name: "Vercel" },
] as const;

export const POPULAR_AI_PROVIDER_IDS: readonly string[] = POPULAR_AI_PROVIDERS.map(
	(provider) => provider.id,
);

export const aiProviderIdSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/);

/** A company, gateway or server that offers models, resolved by `kilo.core/ai-providers`. */
export const AiProviderEntity = defineEntity({
	id: "kilo.core/ai-provider",
	description: "An AI provider, keyed by its id.",
});

export const AI_PROVIDER_SOURCES = [
	"kilo",
	"env",
	"api",
	"oauth",
	"config",
	"custom",
	"plugin",
] as const;

export const aiProviderAuthPromptConditionSchema = z.object({
	key: z.string().min(1),
	op: z.enum(["eq", "neq"]),
	value: z.string(),
});

export const aiProviderAuthPromptSchema = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("text"),
		key: z.string().min(1),
		message: z.string(),
		placeholder: z.string().optional(),
		when: aiProviderAuthPromptConditionSchema.optional(),
	}),
	z.object({
		type: z.literal("select"),
		key: z.string().min(1),
		message: z.string(),
		options: z.array(
			z.object({
				label: z.string(),
				value: z.string(),
				hint: z.string().optional(),
			}),
		),
		when: aiProviderAuthPromptConditionSchema.optional(),
	}),
]);
export type AiProviderAuthPrompt = z.output<typeof aiProviderAuthPromptSchema>;

export const aiProviderAuthMethodSchema = z.object({
	type: z.enum(["oauth", "api"]),
	label: z.string(),
	prompts: z.array(aiProviderAuthPromptSchema).optional(),
});
export type AiProviderAuthMethod = z.output<typeof aiProviderAuthMethodSchema>;

export const aiProviderOAuthAuthorizationSchema = z.object({
	url: z.string(),
	method: z.enum(["auto", "code"]),
	instructions: z.string(),
});
export type AiProviderOAuthAuthorization = z.output<typeof aiProviderOAuthAuthorizationSchema>;

export const AI_PROVIDER_LOCAL_SCOPES = ["machine", "lan"] as const;
export const aiProviderLocalScopeSchema = z.enum(AI_PROVIDER_LOCAL_SCOPES);
export type AiProviderLocalScope = z.output<typeof aiProviderLocalScopeSchema>;

export const aiProviderSchema = z.object({
	id: z.string(),
	name: z.string(),
	/** Optional short description from the provider catalog. */
	description: z.string().optional(),
	/** Catalog ranking hint (lower first), when provided. */
	priority: z.number().optional(),
	/** Usable now: signed in, keyed, or configured. */
	connected: z.boolean(),
	/**
	 * Where it comes from: Kilo's gateway, an environment variable, a stored
	 * API key, an OAuth sign-in, Kilo's config, a custom (OpenAI-compatible)
	 * provider the user added, or a plugin's `kilo.core/ai-provider-source` contribution.
	 */
	source: z.enum(AI_PROVIDER_SOURCES).optional(),
	/** Environment variables that configure it. */
	env: z.array(z.string()),
	/** The user can disconnect it from the app (it isn't environment-sourced or plugin-managed). */
	canDisconnect: z.boolean(),
	/** Authentication methods reported by Kilo for this provider; omitted when default API key only. */
	authMethods: z.array(aiProviderAuthMethodSchema).optional(),
	/**
	 * Where the provider's endpoint runs, when it is local: "machine" for a
	 * loopback endpoint (this computer: localhost, 127.0.0.0/8, ::1), "lan" for a
	 * private/local-network endpoint (shared hardware on the local network).
	 * Omitted for remote providers and unknown endpoints. Classification only:
	 * never expose URLs, hosts with credentials, paths, queries, headers or keys.
	 */
	local: aiProviderLocalScopeSchema.optional(),
});
export type AiProvider = z.output<typeof aiProviderSchema>;

/** The wire formats a custom AI provider's endpoint can speak. */
export const CUSTOM_AI_PROVIDER_API_FORMATS = [
	"openai-compatible",
	"openai-responses",
	"anthropic-messages",
] as const;
export type CustomAiProviderApiFormat = (typeof CUSTOM_AI_PROVIDER_API_FORMATS)[number];

export const customAiProviderSchema = z.object({
	aiProviderId: aiProviderIdSchema,
	name: z.string().trim().min(1).max(200),
	baseUrl: z.url(),
	/** Omit to keep a saved provider's format; a new one speaks `openai-compatible`. */
	apiFormat: z.enum(CUSTOM_AI_PROVIDER_API_FORMATS).optional(),
	/** Omit to keep the stored key; empty to remove it. */
	apiKey: z.string().optional(),
	headers: z.record(z.string().trim().min(1), z.string().trim().min(1)).optional(),
	models: z
		.array(
			z.object({
				modelId: z.string().trim().min(1),
				name: z.string().trim().min(1).max(200),
				reasoning: z.boolean().optional(),
				attachments: z.boolean().optional(),
				contextWindow: z.number().int().positive().optional(),
				maxOutputTokens: z.number().int().positive().optional(),
			}),
		)
		.min(1),
});
export type CustomAiProvider = z.input<typeof customAiProviderSchema>;

/** Any id Kilo lists, which its config allows more of than we do for a new one. */
const aiProviderEvent = z.object({ aiProviderId: z.string() });

export const aiProvidersStateSchema = z.object({
	/** False until the AI providers were read from the running server. */
	ready: z.boolean(),
	/** Every AI provider that is connected or can be, by id. */
	byId: z.record(z.string(), aiProviderSchema),
});
export type AiProvidersState = z.output<typeof aiProvidersStateSchema>;

/**
 * The AI providers the app can use, and connecting to them. Never holds a
 * credential: the methods hand those to Kilo, and are refused to every plugin
 * but kilo.core and kilo.shell. Kilo's own gateway is connected by signing in
 * (`kilo.core/account`), and a contributed AI provider by its plugin.
 */
export const AiProviders = defineDomainObject({
	id: "kilo.core/ai-providers",
	home: "main",
	description: "The AI providers the app can use, and connecting to them.",
	state: aiProvidersStateSchema,
	lookup: (state, aiProviderId) => state.byId[aiProviderId],
	entity: AiProviderEntity,
	methods: {
		/** Reads the AI providers and their models again. */
		refresh: method(nothing, nothing),
		/** Stores an API key (and optional provider metadata) for an AI provider in Kilo. */
		connect: method(
			z.object({
				aiProviderId: aiProviderIdSchema,
				apiKey: z.string().trim().min(1),
				metadata: z.record(z.string(), z.string()).optional(),
			}),
			nothing,
		),
		/** Starts an OAuth authorization flow for a provider's declared auth method. */
		authorizeOAuth: method(
			z.object({
				aiProviderId: aiProviderIdSchema,
				method: z.number().int().min(0),
				inputs: z.record(z.string(), z.string()).optional(),
			}),
			aiProviderOAuthAuthorizationSchema,
		),
		/** Completes an in-flight OAuth flow for a provider and reads the AI providers again. */
		completeOAuth: method(
			z.object({
				aiProviderId: aiProviderIdSchema,
				method: z.number().int().min(0),
				code: z.string().optional(),
			}),
			nothing,
		),
		/** Aborts an in-flight OAuth completion attempt for a provider, if any. */
		cancelOAuth: method(z.object({ aiProviderId: aiProviderIdSchema }), nothing),
		/** Removes its stored credentials, and the provider itself when it is a custom one. */
		disconnect: method(z.object({ aiProviderId: aiProviderIdSchema }), nothing),
		/** Adds or replaces an OpenAI-compatible AI provider in the user's Kilo config. */
		saveCustom: method(customAiProviderSchema, nothing),
		/** The custom AI provider as saved, for editing; its key is masked. Null when absent. */
		custom: method(
			z.object({ aiProviderId: aiProviderIdSchema }),
			customAiProviderSchema.nullable(),
		),
		/** Which of these environment variables are set. */
		presentEnv: method(
			z.object({ names: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)).max(32) }),
			z.object({ names: z.array(z.string()) }),
		),
	},
	events: {
		/** An AI provider became usable: connected here, or found so by a later read. */
		connected: aiProviderEvent,
		/** An AI provider can no longer be used. */
		disconnected: aiProviderEvent,
	},
});

/** What an AI provider contribution gives Kilo, read whenever its config is reconciled. */
export interface AiProviderConfig {
	/** The provider's entry in Kilo's `provider` config, in Kilo's own shape. */
	readonly entry: Readonly<Record<string, unknown>>;
	/**
	 * Environment the entry refers to (`{env:NAME}`), given to the server
	 * process. `PATH`, proxies and `KILO_` / `XDG_` / loader variables are refused.
	 */
	readonly env?: Readonly<Record<string, string>>;
	/**
	 * Each model's real context window, by model id, for models whose entry
	 * tells Kilo less (a `limit.context` of 0 turns Kilo's own overflow checks
	 * off). Shown to people as the model's context; never written to Kilo.
	 */
	readonly contextWindows?: Readonly<Record<string, number>>;
}

export interface AiProviderSource {
	/** Undefined removes the provider. */
	read(): AiProviderConfig | undefined;
	subscribe?(onChange: () => void): () => void;
}

/**
 * An AI provider entry in Kilo's config, owned by the contributing plugin
 * (the local model server). A change to its entry rewrites the app-owned
 * config; a change to its env restarts a running server.
 */
export const AiProviderSourcePoint = defineExtensionPoint({
	id: "kilo.core/ai-provider-source",
	kind: "additive",
	description: "An AI provider entry in Kilo's config.",
	metadata: z.object({ aiProviderId: aiProviderIdSchema }),
	implementation: implementation<AiProviderSource>("main"),
});
