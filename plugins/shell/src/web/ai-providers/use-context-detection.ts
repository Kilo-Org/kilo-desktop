import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Models } from "@kilo-desktop/plugin-core/contracts";

import {
	isHttpUrl,
	limitText,
	serverConnection,
	withDetectedContext,
	type CustomProviderFormState,
	type ModelRow,
} from "./custom-provider";

type Connection = Pick<CustomProviderFormState, "baseURL" | "apiKey" | "headers">;

interface Detection {
	readonly connection: Connection;
	/** What the row's context field showed when the server was asked. */
	readonly asked: string;
	readonly status: "detecting" | "unknown";
}

export type DetectionStatus = "idle" | Detection["status"];

function sameConnection(a: Connection, b: Connection): boolean {
	return a.baseURL === b.baseURL && a.apiKey === b.apiKey && a.headers === b.headers;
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
	const available = models !== null && isHttpUrl(form.baseURL.trim());

	const statusOf = (row: ModelRow): DetectionStatus => {
		const detection = detections[row.rowID];
		if (!detection || !sameConnection(detection.connection, form)) return "idle";
		if (detection.status === "unknown" && limitText(row, "contextWindow") !== detection.asked)
			return "idle";
		return detection.status;
	};

	const detect = async (rows: readonly ModelRow[]) => {
		if (!models || !available || rows.length === 0) return;
		const connection: Connection = form;
		const mark = (status: Detection["status"], marked: readonly ModelRow[]) =>
			Object.fromEntries(
				marked.map((row) => [
					row.rowID,
					{ connection, asked: limitText(row, "contextWindow"), status },
				]),
			);
		setDetections((current) => ({ ...current, ...mark("detecting", rows) }));
		const { contextWindows } = await models.methods
			.detectCustomModelContext({
				...serverConnection(form, { aiProviderId, apiKey }),
				modelIds: rows.map((row) => row.id),
			})
			.catch(() => ({ contextWindows: {} as Record<string, number> }));
		// A Map, so a model named like an Object.prototype member isn't found by accident.
		const detectedContexts = new Map(Object.entries(contextWindows));

		const asked = new Map(rows.map((row) => [row.rowID, limitText(row, "contextWindow")]));
		updateForm((current) => {
			if (!sameConnection(current, connection)) return current;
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
