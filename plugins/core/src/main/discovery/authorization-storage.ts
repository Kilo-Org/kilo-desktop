import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import { KernelError, KernelKeychain, mainHost, type PluginSdk } from "@kilo-desktop/kernel";

import type { Grant } from "./authorization";

export type SavedGrant = {
	grant: Grant;
	clientId: string;
	refreshToken: string | undefined;
	expiresAt: number | undefined;
};

function keychainUnavailable(): never {
	throw new KernelError("UNAVAILABLE", "Kilo could not access the system keychain.");
}

/**
 * A JWT plus a refresh token can exceed Windows Credential Manager's 2560-byte limit.
 * Keep only a random key in the OS keychain and an authenticated envelope in core's
 * atomic store. Bind it to this profile, Kilo account + org and provider, including
 * on restore. No plaintext fallback if the keychain is unavailable.
 */
export function grantStore(sdk: PluginSdk, owner: string, source: string) {
	const { storage } = mainHost(sdk);
	const keychain = sdk.domainObjects.get(KernelKeychain)?.methods;
	if (!keychain) return keychainUnavailable();
	const id = createHash("sha256")
		.update(JSON.stringify([storage.dir, owner, source]))
		.digest("hex");
	const key = `discovery-${id}`;
	const envelope = () =>
		storage.kv<{ sealed: string | null }>({ namespace: key, defaults: { sealed: null } });
	let secret: string | null = null;
	return {
		async read(): Promise<SavedGrant | null> {
			secret = await keychain.get({ key }).catch(keychainUnavailable);
			if (!secret) return null;
			const sealed = envelope().get("sealed");
			if (!sealed) return null;
			try {
				const data = Buffer.from(sealed, "base64");
				const decipher = createDecipheriv(
					"aes-256-gcm",
					Buffer.from(secret, "base64"),
					data.subarray(0, 12),
					{ authTagLength: 16 },
				);
				decipher.setAAD(Buffer.from(key));
				decipher.setAuthTag(data.subarray(12, 28));
				const clear = Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]);
				return JSON.parse(clear.toString()) as SavedGrant;
			} catch {
				// A replaced or damaged envelope requires fresh consent and a new key.
				secret = null;
				return null;
			}
		},
		async save(value: SavedGrant, signal: AbortSignal) {
			signal.throwIfAborted();
			if (!secret) {
				secret = randomBytes(32).toString("base64");
				await keychain.set({ key, value: secret }).catch(keychainUnavailable);
				signal.throwIfAborted();
			}
			const iv = randomBytes(12);
			const cipher = createCipheriv("aes-256-gcm", Buffer.from(secret, "base64"), iv);
			cipher.setAAD(Buffer.from(key));
			const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
			envelope().set({ sealed: Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64") });
		},
		async clear() {
			secret = null;
			try {
				await keychain.delete({ key }).catch(keychainUnavailable);
			} finally {
				envelope().clear();
			}
		},
	};
}
