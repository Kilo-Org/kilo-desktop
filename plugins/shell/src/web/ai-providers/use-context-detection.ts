import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Models } from "@kilo-desktop/plugin-core/contracts";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import {
	isHttpUrl,
	limitText,
	serverConnection,
	withDetectedContext,
	type CustomProviderFormState,
	type ModelRow,
} from "./custom-provider";
import { detectContextWindows } from "./detect-context-windows";

/** Everything about the server that a request depends on. */
interface Connection extends Pick<CustomProviderFormState, "baseURL" | "apiFormat" | "headers"> {
	readonly aiProviderId: string | undefined;
	/** As sent, not as shown: removing a stored key leaves the form's key field empty. */
	readonly apiKey: string | undefined;
}

interface Detection {
	readonly connection: Connection;
	/** What the row's context field showed when the server was asked. */
	readonly asked: string;
	readonly status: "detecting" | "unknown";
}

export type DetectionStatus = "idle" | Detection["status"];

function sameConnection(a: Connection, b: Connection): boolean {
	return (
		a.baseURL === b.baseURL &&
		a.apiFormat === b.apiFormat &&
		a.headers === b.headers &&
		a.aiProviderId === b.aiProviderId &&
		a.apiKey === b.apiKey
	);
}

/**
 * Asks kilo.core for the context sizes the form's server runs its models
 * with, row by row. An answer is dropped for a connection the person has
 * edited since, and for a row whose context they changed meanwhile.
 */
export function useContextDetection(input: {
	readonly form: CustomProviderFormState;
	/** The saved provider being edited, whose stored key can be used. */
	readonly aiProviderId: string | undefined;
	/** As the contract reads it: undefined uses the stored key. */
	readonly apiKey: string | undefined;
	readonly updateForm: (
		update: (current: CustomProviderFormState) => CustomProviderFormState,
	) => void;
}) {
	const models = useDomainObject(Models);
	const [detections, setDetections] = useState<Readonly<Record<string, Detection>>>({});
	const { form, aiProviderId, apiKey, updateForm } = input;
	const currentConnection: Connection = {
		baseURL: form.baseURL,
		apiFormat: form.apiFormat,
		headers: form.headers,
		aiProviderId,
		apiKey,
	};
	const latestConnection = useLatestRef(currentConnection);
	const available = models !== null && isHttpUrl(form.baseURL.trim());

	const statusOf = (row: ModelRow): DetectionStatus => {
		const detection = detections[row.rowID];
		if (!detection || !sameConnection(detection.connection, currentConnection)) return "idle";
		if (detection.status === "unknown" && limitText(row, "contextWindow") !== detection.asked)
			return "idle";
		return detection.status;
	};

	const detect = async (rows: readonly ModelRow[]) => {
		if (!models || !available || rows.length === 0) return;
		const connection: Connection = { ...currentConnection };
		const mark = (status: Detection["status"], marked: readonly ModelRow[]) =>
			Object.fromEntries(
				marked.map((row) => [
					row.rowID,
					{ connection, asked: limitText(row, "contextWindow"), status },
				]),
			);
		setDetections((current) => ({ ...current, ...mark("detecting", rows) }));
		const detectedContexts = await detectContextWindows(
			(input) => models.methods.detectCustomModelContext(input),
			serverConnection(form, { aiProviderId, apiKey }),
			rows.map((row) => row.id),
		);

		const asked = new Map(rows.map((row) => [row.rowID, limitText(row, "contextWindow")]));
		// The connection check and the write stay in one updater, so an edit that
		// commits between them can't let a stale answer land on the new form.
		updateForm((current) => {
			if (!sameConnection(latestConnection.current, connection)) return current;
			return {
				...current,
				models: current.models.map((row) => {
					const detected = detectedContexts.get(row.id);
					const untouched = asked.get(row.rowID) === limitText(row, "contextWindow");
					return detected !== undefined && untouched ? withDetectedContext(row, detected) : row;
				}),
			};
		});
		setDetections((current) => {
			const others = Object.entries(current).filter(
				([rowID, detection]) => !asked.has(rowID) || detection.connection !== connection,
			);
			const unknown = rows.filter((row) => !detectedContexts.has(row.id));
			return { ...mark("unknown", unknown), ...Object.fromEntries(others) };
		});
	};

	return { available, statusOf, detect };
}
