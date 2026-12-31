import { useVirtualizer } from "@tanstack/react-virtual";
import {
	ChevronDownIcon,
	ExternalLinkIcon,
	PlusIcon,
	RefreshCwIcon,
	RotateCcwIcon,
	Trash2Icon,
	TriangleAlertIcon,
} from "lucide-react";
import {
	useId,
	useRef,
	useState,
	type ChangeEvent,
	type FormEvent,
	type ReactNode,
	type RefObject,
} from "react";

import { useStableCallback } from "@kilo-desktop/ui/hooks/use-stable";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Badge } from "@kilo-desktop/ui/components/badge";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@kilo-desktop/ui/components/table";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Button } from "@kilo-desktop/ui/components/button";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import {
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	InputGroup,
	InputGroupAddon,
	InputGroupButton,
	InputGroupInput,
} from "@kilo-desktop/ui/components/input-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { Separator } from "@kilo-desktop/ui/components/separator";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import type {
	CustomAiProvider,
	CustomAiProviderApiFormat,
} from "@kilo-desktop/plugin-core/contracts";

import { ApiKeyField } from "./ApiKeyField";
import {
	API_FORMAT_ITEMS,
	emptyForm,
	findDuplicate,
	formFromCustomAiProvider,
	generateProviderID,
	needsContext,
	hasTypedLimitError,
	limitText,
	readTypedLimits,
	typedLimitError,
	withTypedLimit,
	type LimitField,
	tokenLimitError,
	toCustomAiProvider,
	validateHeaders,
	followsServerContext,
	modelLabel,
	serverConnection,
	urlOrigin,
	withoutStaleDetectedContexts,
	type CustomProviderFormState,
	type HeaderRow,
	type ModelRow,
} from "./custom-provider";
import { ServerModelPicker } from "./ServerModelPicker";
import { useContextDetection, type DetectionStatus } from "./use-context-detection";

/** Same docs deep-link as Kilo VS Code / Cursor custom provider UI. */
const CUSTOM_PROVIDER_DOCS_URL = "https://kilo.ai/docs/ai-providers#custom-provider";
/** The add row under the models table: the table's column widths and cell padding, so they line up. */
const MODEL_ROW_LAYOUT =
	"grid min-w-0 grid-cols-[minmax(0,1fr)_7.5rem_6rem_5.5rem_5.5rem_5rem] items-center py-2.5 *:min-w-0 *:px-2";
/** Centres a checkbox under its header, undoing the table's own checkbox padding. */
const CHECKBOX_CELL = "[&:has([role=checkbox])]:pr-2";
const HEADER_ROW_LAYOUT =
	"grid min-w-0 grid-cols-[minmax(8rem,1fr)_minmax(10rem,1.5fr)_3.5rem] items-center gap-2";

type CustomProviderFormProps = {
	/** The saved provider being edited; null adds a new one. */
	existing: CustomAiProvider | null;
	blockedIds: readonly string[];
	pending: boolean;
	error: string | null;
	/**
	 * `dialog` renders inside a `DialogContent` with its own header, scroll
	 * region, and footer; `inline` renders bare fields and actions for an
	 * expanded settings row.
	 */
	layout?: "dialog" | "inline";
	stepIndicator?: ReactNode;
	onBack?: () => void;
	onCancel(): void;
	onSubmit(provider: CustomAiProvider): Promise<void>;
};

export const EMBEDDED_CUSTOM_PROVIDER_CONTENT_CLASS_NAME =
	"sm:max-w-2xl max-h-[min(48rem,calc(100dvh-4rem))] grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0";

function emptyModel(): ModelRow {
	return { rowID: crypto.randomUUID(), id: "", reasoning: false, supportsImages: false };
}

interface LimitInputProps {
	value: string;
	"aria-invalid": true | undefined;
	onChange(event: ChangeEvent<HTMLInputElement>): void;
	onBlur(): void;
}

/** A listed model's context limit, with a button that reads it from the server. */
function ModelContextInput({
	model,
	index,
	status,
	canDetect,
	input,
	onDetect,
}: {
	model: ModelRow;
	index: number;
	status: DetectionStatus;
	canDetect: boolean;
	input: LimitInputProps;
	onDetect(): void;
}) {
	const detecting = status === "detecting";
	return (
		<InputGroup>
			<InputGroupInput
				inputMode="numeric"
				className="tabular-nums"
				placeholder="Unset"
				aria-label={`Context limit for ${model.id}`}
				{...input}
				data-qa-id={`kilo-providers-model-context-${index}`}
			/>
			<InputGroupAddon align="inline-end">
				<Tooltip>
					<TooltipTrigger
						render={
							<InputGroupButton
								size="icon-xs"
								aria-label={`Auto detect context for ${model.id}`}
								// Not `disabled`, which would dim the whole field.
								aria-disabled={detecting || !canDetect || undefined}
								className="aria-disabled:opacity-50"
								onClick={() => {
									if (!detecting && canDetect) onDetect();
								}}
								data-qa-id={`kilo-providers-detect-context-${index}`}
							/>
						}
					>
						{detecting ? <Spinner aria-hidden="true" /> : <RefreshCwIcon />}
					</TooltipTrigger>
					<TooltipContent>
						{canDetect ? "Auto detect context" : "Enter the base URL to detect the context"}
					</TooltipContent>
				</Tooltip>
			</InputGroupAddon>
		</InputGroup>
	);
}

/** Where a listed model's context came from, or that the server didn't tell it. */
function ModelContextNote({
	model,
	index,
	status,
}: {
	model: ModelRow;
	index: number;
	status: DetectionStatus;
}) {
	if (status === "unknown") {
		return (
			<p
				className="text-warning truncate text-xs"
				title="The server didn't tell this model's context size"
				data-qa-id={`kilo-providers-model-context-unknown-${index}`}
			>
				Context not detected
			</p>
		);
	}
	if (!model.contextWindow || !followsServerContext(model)) return null;
	return (
		<p
			className="text-muted-foreground truncate text-xs"
			data-qa-id={`kilo-providers-model-context-detected-${index}`}
		>
			Context from server
		</p>
	);
}

/** Estimated height of one model row (an input + cell padding + border); measured once rendered. */
const MODEL_ROW_ESTIMATE_PX = 53;
const MODEL_ROW_OVERSCAN = 6;

/**
 * The rendered row window as plain values, so the compiled table never holds
 * the virtualizer instance (whose identity stays fixed while its output changes).
 */
function useModelRowWindow(
	models: readonly ModelRow[],
	scrollRef: RefObject<HTMLDivElement | null>,
) {
	// TanStack Virtual returns a mutable instance the compiler cannot memoize safely.
	"use no memo";
	// This hook opts out of the compiler and returns plain values, not the instance.
	// react-doctor-disable-next-line react-hooks-js/incompatible-library
	const virtualizer = useVirtualizer({
		count: models.length,
		getScrollElement: () => scrollRef.current,
		estimateSize: () => MODEL_ROW_ESTIMATE_PX,
		getItemKey: (index) => models[index]?.rowID ?? index,
		overscan: MODEL_ROW_OVERSCAN,
	});
	const rows = virtualizer.getVirtualItems();
	return {
		rows,
		paddingTop: rows[0]?.start ?? 0,
		paddingBottom: rows.length > 0 ? Math.max(0, virtualizer.getTotalSize() - rows.at(-1)!.end) : 0,
		measureElement: virtualizer.measureElement,
	};
}

interface ModelTableRowProps {
	readonly model: ModelRow;
	readonly index: number;
	readonly detectionStatus: DetectionStatus;
	readonly canDetect: boolean;
	readonly contextInvalid: boolean;
	readonly outputInvalid: boolean;
	readonly rowRef: (node: HTMLTableRowElement | null) => void;
	readonly onRowUnmount: (rowID: string) => void;
	readonly onLimitChange: (rowID: string, field: LimitField, text: string) => void;
	readonly onLimitBlur: (rowID: string, field: LimitField) => void;
	readonly onDetect: (model: ModelRow) => void;
	readonly onUpdate: (rowID: string, patch: Partial<ModelRow>) => void;
	readonly onRemove: (rowID: string) => void;
}

function ModelTableRow({
	model,
	index,
	detectionStatus,
	canDetect,
	contextInvalid,
	outputInvalid,
	rowRef,
	onRowUnmount,
	onLimitChange,
	onLimitBlur,
	onDetect,
	onUpdate,
	onRemove,
}: ModelTableRowProps) {
	const tableRowRef = (node: HTMLTableRowElement | null) => {
		rowRef(node);
		if (!node) return;
		return () => {
			rowRef(null);
			onRowUnmount(model.rowID);
		};
	};

	return (
		<TableRow ref={tableRowRef} data-index={index} data-qa-id={`kilo-providers-model-row-${index}`}>
			<TableCell>
				<p className="truncate font-mono" title={model.id}>
					{modelLabel(model.id)}
				</p>
				<ModelContextNote model={model} index={index} status={detectionStatus} />
			</TableCell>
			<TableCell>
				<ModelContextInput
					model={model}
					index={index}
					status={detectionStatus}
					canDetect={canDetect}
					input={{
						value: limitText(model, "contextWindow"),
						"aria-invalid": contextInvalid || undefined,
						onChange: (event) => onLimitChange(model.rowID, "contextWindow", event.target.value),
						onBlur: () => onLimitBlur(model.rowID, "contextWindow"),
					}}
					onDetect={() => onDetect(model)}
				/>
			</TableCell>
			<TableCell>
				<Input
					inputMode="numeric"
					className="tabular-nums"
					placeholder="Auto"
					aria-label={`Max output for ${model.id}`}
					value={limitText(model, "maxOutputTokens")}
					aria-invalid={outputInvalid || undefined}
					onChange={(event) => onLimitChange(model.rowID, "maxOutputTokens", event.target.value)}
					onBlur={() => onLimitBlur(model.rowID, "maxOutputTokens")}
					data-qa-id={`kilo-providers-model-output-${index}`}
				/>
			</TableCell>
			<TableCell className={CHECKBOX_CELL}>
				<div className="flex justify-center">
					<Checkbox
						checked={model.reasoning}
						onCheckedChange={(checked) => onUpdate(model.rowID, { reasoning: checked })}
						aria-label={`Reasoning support for ${model.id}`}
						data-qa-id={`kilo-providers-model-reasoning-${index}`}
					/>
				</div>
			</TableCell>
			<TableCell className={CHECKBOX_CELL}>
				<div className="flex justify-center">
					<Checkbox
						checked={model.supportsImages}
						onCheckedChange={(checked) => onUpdate(model.rowID, { supportsImages: checked })}
						aria-label={`Image input support for ${model.id}`}
						data-qa-id={`kilo-providers-model-images-${index}`}
					/>
				</div>
			</TableCell>
			<TableCell className="text-center">
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label={`Remove ${model.id}`}
					onClick={() => onRemove(model.rowID)}
					data-qa-id={`kilo-providers-model-remove-${index}`}
				>
					<Trash2Icon />
				</Button>
			</TableCell>
		</TableRow>
	);
}

interface ModelsTableProps {
	readonly models: readonly ModelRow[];
	readonly allModelsSupportReasoning: boolean;
	readonly allModelsSupportImages: boolean;
	readonly editingLimit: string | null;
	readonly oversizedOutputRow: string | null;
	readonly contextRequired: boolean;
	readonly canDetect: boolean;
	readonly statusOf: (model: ModelRow) => DetectionStatus;
	readonly onUpdateAll: (patch: Partial<ModelRow>) => void;
	readonly onRowUnmount: (rowID: string) => void;
	readonly onLimitChange: (rowID: string, field: LimitField, text: string) => void;
	readonly onLimitBlur: (rowID: string, field: LimitField) => void;
	readonly onDetect: (model: ModelRow) => void;
	readonly onUpdateModel: (rowID: string, patch: Partial<ModelRow>) => void;
	readonly onRemoveModel: (rowID: string) => void;
}

function ModelsTable({
	models,
	allModelsSupportReasoning,
	allModelsSupportImages,
	editingLimit,
	oversizedOutputRow,
	contextRequired,
	canDetect,
	statusOf,
	onUpdateAll,
	onRowUnmount,
	onLimitChange,
	onLimitBlur,
	onDetect,
	onUpdateModel,
	onRemoveModel,
}: ModelsTableProps) {
	const scrollRef = useRef<HTMLDivElement>(null);
	const { rows, paddingTop, paddingBottom, measureElement } = useModelRowWindow(models, scrollRef);

	return (
		<div
			ref={scrollRef}
			className="scroll-fade-y max-h-60 overflow-y-auto"
			data-qa-id="kilo-providers-models-scroll"
		>
			<Table className="table-fixed" aria-label="Models">
				<TableHeader>
					<TableRow>
						<TableHead scope="col">Model ID</TableHead>
						<TableHead scope="col" className="w-[7.5rem]">
							Context
						</TableHead>
						<TableHead scope="col" className="w-24">
							Max output
						</TableHead>
						<TableHead scope="col" className="w-[5.5rem] text-center">
							Reasoning
						</TableHead>
						<TableHead scope="col" className="w-[5.5rem] text-center">
							Images
						</TableHead>
						<TableHead scope="col" className="w-20">
							<span className="sr-only">Actions</span>
						</TableHead>
					</TableRow>
				</TableHeader>
				{models.length > 0 ? (
					<TableBody>
						<TableRow>
							<TableCell className="text-muted-foreground font-medium">All models</TableCell>
							<TableCell />
							<TableCell />
							<TableCell className={CHECKBOX_CELL}>
								<div className="flex justify-center">
									<Checkbox
										checked={allModelsSupportReasoning}
										onCheckedChange={(checked) => onUpdateAll({ reasoning: checked })}
										aria-label="Toggle reasoning support for all models"
										data-qa-id="kilo-providers-model-reasoning-all"
									/>
								</div>
							</TableCell>
							<TableCell className={CHECKBOX_CELL}>
								<div className="flex justify-center">
									<Checkbox
										checked={allModelsSupportImages}
										onCheckedChange={(checked) => onUpdateAll({ supportsImages: checked })}
										aria-label="Toggle image input support for all models"
										data-qa-id="kilo-providers-model-images-all"
									/>
								</div>
							</TableCell>
							<TableCell />
						</TableRow>
						{paddingTop > 0 ? (
							<tr aria-hidden="true">
								<td colSpan={6} style={{ height: paddingTop, padding: 0 }} />
							</tr>
						) : null}
						{rows.map((virtualRow) => {
							const model = models[virtualRow.index];
							if (!model) return null;
							const status = statusOf(model);
							const contextKey = `${model.rowID}:contextWindow`;
							const outputKey = `${model.rowID}:maxOutputTokens`;
							const contextInvalid =
								(editingLimit !== contextKey && typedLimitError(model, "contextWindow") !== null) ||
								(contextRequired && needsContext(model) && status !== "detecting");
							const outputInvalid =
								oversizedOutputRow === model.rowID ||
								(editingLimit !== outputKey && typedLimitError(model, "maxOutputTokens") !== null);
							return (
								<ModelTableRow
									key={virtualRow.key}
									model={model}
									index={virtualRow.index}
									detectionStatus={status}
									canDetect={canDetect}
									contextInvalid={contextInvalid}
									outputInvalid={outputInvalid}
									rowRef={measureElement}
									onRowUnmount={onRowUnmount}
									onLimitChange={onLimitChange}
									onLimitBlur={onLimitBlur}
									onDetect={onDetect}
									onUpdate={onUpdateModel}
									onRemove={onRemoveModel}
								/>
							);
						})}
						{paddingBottom > 0 ? (
							<tr aria-hidden="true">
								<td colSpan={6} style={{ height: paddingBottom, padding: 0 }} />
							</tr>
						) : null}
					</TableBody>
				) : null}
			</Table>
		</div>
	);
}

function emptyHeader(): HeaderRow {
	return { rowID: crypto.randomUUID(), key: "", value: "" };
}

export function CustomProviderForm({
	existing,
	blockedIds,
	pending,
	error,
	layout = "dialog",
	stepIndicator,
	onBack,
	onCancel,
	onSubmit,
}: CustomProviderFormProps) {
	const os = useDomainObject(KernelOs);
	// Several inline editors can be expanded at once, so field ids must be unique per form.
	const fieldId = useId();
	const ids = {
		name: `${fieldId}-name`,
		npm: `${fieldId}-npm`,
		url: `${fieldId}-url`,
		key: `${fieldId}-key`,
		modelId: `${fieldId}-model-id`,
		headerKey: `${fieldId}-header-key`,
		headerValue: `${fieldId}-header-value`,
	};
	const inline = layout === "inline";
	const editing = existing !== null;
	const [form, setForm] = useState<CustomProviderFormState>(() =>
		existing ? formFromCustomAiProvider(existing) : emptyForm(),
	);
	const [modelDraft, setModelDraft] = useState<ModelRow>(emptyModel);
	const [modelDraftError, setModelDraftError] = useState<string | null>(null);
	/** The row whose max output `modelDraftError` is about. */
	const [oversizedOutputRow, setOversizedOutputRow] = useState<string | null>(null);
	const showModelError = (error: string | null, outputRow: string | null = null) => {
		setModelDraftError(error);
		setOversizedOutputRow(outputRow);
	};
	const [headerDraft, setHeaderDraft] = useState<HeaderRow>(emptyHeader);
	const [headerDraftError, setHeaderDraftError] = useState<string | null>(null);
	const [localError, setLocalError] = useState<string | null>(null);
	const [apiKeyChanged, setApiKeyChanged] = useState(false);
	/** Whether saved headers were cleared for an origin change, so any headers now are the person's. */
	const headersEnteredForOrigin = useRef(false);
	/**
	 * Whether an edit has already left the saved origin. The one-time credential
	 * cleanup keys off this, not the last render's origin, so it still runs when
	 * the URL reaches a new origin after passing through an invalid value.
	 */
	const leftSavedOrigin = useRef(false);
	/** The headers and key as they were just before leaving the saved origin, restored on return. */
	const savedOriginCredentials = useRef<{
		readonly headers: readonly HeaderRow[];
		readonly apiKey: string;
		readonly apiKeyChanged: boolean;
		readonly headerDraft: HeaderRow;
	} | null>(null);
	const [advancedOpen, setAdvancedOpen] = useState(() =>
		existing ? Object.keys(existing.headers ?? {}).length > 0 : false,
	);
	const formError = localError ?? error;
	const savedOrigin = existing ? urlOrigin(existing.baseUrl) : undefined;
	const formOrigin = urlOrigin(form.baseURL);
	const originChanged =
		editing && savedOrigin !== undefined && formOrigin !== undefined && formOrigin !== savedOrigin;
	/**
	 * What the contract receives. A new origin never preserves the old key (the
	 * save rejects that, since a stored key may exist even when it isn't listed):
	 * a typed key is sent, otherwise a blank one removes the old key.
	 */
	const apiKeyParam = originChanged
		? apiKeyChanged && form.apiKey.trim()
			? form.apiKey.trim()
			: ""
		: apiKeyChanged
			? form.apiKey.trim()
			: undefined;
	const apiKeyRemovalPending = editing && apiKeyChanged && !form.apiKey.trim();
	const connectionInput = {
		aiProviderId: existing?.aiProviderId,
		apiKey: apiKeyParam,
	};
	const contextDetection = useContextDetection({ form, ...connectionInput, updateForm: setForm });
	/** Applies a form edit, clearing detected contexts when the server connection changed. */
	const editConnection = (
		update: (current: CustomProviderFormState) => CustomProviderFormState,
	) => {
		setForm((current) => {
			const next = update(current);
			const changed =
				next.baseURL !== current.baseURL ||
				next.apiFormat !== current.apiFormat ||
				next.headers !== current.headers;
			return changed ? withoutStaleDetectedContexts(next) : next;
		});
	};

	/** The limit field being typed in, which isn't judged until it is left. */
	const [editingLimit, setEditingLimit] = useState<string | null>(null);
	/** Set once saving was refused for a missing context, to mark the fields that need one. */
	const [contextRequired, setContextRequired] = useState(false);
	const lacksContext = (row: ModelRow) =>
		needsContext(row) && contextDetection.statusOf(row) !== "detecting";
	const limitInput = (
		row: ModelRow,
		field: LimitField,
		update: (change: (current: ModelRow) => ModelRow) => void,
	): LimitInputProps => {
		const key = `${row.rowID}:${field}`;
		const oversized = field === "maxOutputTokens" && oversizedOutputRow === row.rowID;
		const unreadable = editingLimit !== key && typedLimitError(row, field) !== null;
		const missing = field === "contextWindow" && contextRequired && lacksContext(row);
		return {
			value: limitText(row, field),
			"aria-invalid": oversized || unreadable || missing || undefined,
			onChange: (event) => {
				const text = event.target.value;
				setEditingLimit(key);
				update((current) => withTypedLimit(current, field, text));
				if (oversizedOutputRow === row.rowID) showModelError(null);
			},
			onBlur: () => {
				setEditingLimit(null);
				update(readTypedLimits);
			},
		};
	};

	const addServerModels = (modelIds: readonly string[]) => {
		const listed = new Set(form.models.map((model) => model.id));
		const added = modelIds
			.filter((id) => !listed.has(id))
			.map((id): ModelRow => ({ ...emptyModel(), id }));
		setForm((current) => ({ ...current, models: [...current.models, ...added] }));
		showModelError(null);
		void contextDetection.detect(added);
	};

	const addModel = () => {
		const id = modelDraft.id.trim();
		if (!id) {
			showModelError("Enter a model ID");
			return;
		}
		if (form.models.some((model) => model.id === id)) {
			showModelError(`Model ID "${id}" is already added`);
			return;
		}
		const added = readTypedLimits({ ...modelDraft, id });
		if (hasTypedLimitError(added)) {
			setEditingLimit(null);
			return;
		}
		const limitError = tokenLimitError(added);
		if (limitError) {
			showModelError(limitError, added.rowID);
			return;
		}
		setForm((current) => ({ ...current, models: [...current.models, added] }));
		setModelDraft(emptyModel());
		showModelError(null);
		if (!added.contextWindow) void contextDetection.detect([added]);
	};

	const addHeader = () => {
		const header = {
			...headerDraft,
			key: headerDraft.key.trim(),
			value: headerDraft.value.trim(),
		};
		const validationError = validateHeaders([...form.headers, header]);
		if (validationError) {
			setHeaderDraftError(validationError);
			return;
		}
		editConnection((current) => ({
			...current,
			headers: [...current.headers, header],
		}));
		setHeaderDraft(emptyHeader());
		setHeaderDraftError(null);
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const aiProviderId = existing?.aiProviderId ?? generateProviderID(form.name, blockedIds);
		const pendingModel = modelDraft.id.trim() ? [{ ...modelDraft, id: modelDraft.id.trim() }] : [];
		const models = [...form.models, ...pendingModel].map(readTypedLimits);
		const model = findDuplicate(models.map((row) => row.id));
		if (model) {
			showModelError(`Model ID "${model}" is already added`);
			return;
		}
		if (models.some(hasTypedLimitError)) {
			setEditingLimit(null);
			return;
		}
		if (models.some(needsContext)) {
			setContextRequired(true);
			return;
		}
		const oversized = models.find((row) => tokenLimitError(row) !== null);
		if (oversized) {
			showModelError(tokenLimitError(oversized), oversized.rowID);
			return;
		}
		const pendingHeader =
			headerDraft.key.trim() || headerDraft.value.trim()
				? [{ ...headerDraft, key: headerDraft.key.trim(), value: headerDraft.value.trim() }]
				: [];
		const headers = [...form.headers, ...pendingHeader];
		const headerError = validateHeaders(headers);
		if (headerError) {
			setAdvancedOpen(true);
			setHeaderDraftError(headerError);
			return;
		}
		const provider = toCustomAiProvider(
			{ ...form, models, headers },
			{
				aiProviderId,
				apiKey: apiKeyParam,
				explicitHeaders: originChanged && headersEnteredForOrigin.current,
			},
		);
		if ("error" in provider) {
			setLocalError(provider.error);
			return;
		}
		setLocalError(null);
		setHeaderDraftError(null);
		void onSubmit(provider.value);
	};

	const changeModel = (rowID: string, change: (current: ModelRow) => ModelRow) => {
		setForm((current) => ({
			...current,
			models: current.models.map((row) => (row.rowID === rowID ? change(row) : row)),
		}));
	};

	const updateModel = useStableCallback((rowID: string, patch: Partial<ModelRow>) => {
		changeModel(rowID, (current) => ({ ...current, ...patch }));
	});

	const removeModel = useStableCallback((rowID: string) => {
		setForm((current) => ({
			...current,
			models: current.models.filter((row) => row.rowID !== rowID),
		}));
	});

	const updateAllModels = useStableCallback((patch: Partial<ModelRow>) => {
		setForm((current) => ({
			...current,
			models: current.models.map((row) => ({ ...row, ...patch })),
		}));
	});

	const handleModelLimitChange = useStableCallback(
		(rowID: string, field: LimitField, text: string) => {
			setEditingLimit(`${rowID}:${field}`);
			changeModel(rowID, (current) => withTypedLimit(current, field, text));
			if (oversizedOutputRow === rowID) showModelError(null);
		},
	);

	const handleModelLimitBlur = useStableCallback((rowID: string, field: LimitField) => {
		const key = `${rowID}:${field}`;
		setEditingLimit((current) => (current === key ? null : current));
		changeModel(rowID, readTypedLimits);
	});

	const handleModelRowUnmount = useStableCallback((rowID: string) => {
		setEditingLimit((current) =>
			current !== null && current.startsWith(`${rowID}:`) ? null : current,
		);
		setForm((current) => {
			const row = current.models.find((item) => item.rowID === rowID);
			if (
				!row?.typed ||
				(row.typed.contextWindow === undefined && row.typed.maxOutputTokens === undefined)
			) {
				return current;
			}
			const next = readTypedLimits(row);
			if (next === row) return current;
			return {
				...current,
				models: current.models.map((item) => (item.rowID === rowID ? next : item)),
			};
		});
	});

	const handleDetectModel = useStableCallback((model: ModelRow) => {
		void contextDetection.detect([model]);
	});

	const withoutContext = [...form.models, modelDraft]
		.filter(lacksContext)
		.map((row) => modelLabel(row.id.trim()));
	const modelError =
		modelDraftError ??
		[...form.models, modelDraft]
			.flatMap((row) =>
				(["contextWindow", "maxOutputTokens"] as const).map((field) =>
					editingLimit === `${row.rowID}:${field}` ? null : typedLimitError(row, field),
				),
			)
			.find((message) => message !== null) ??
		(contextRequired && withoutContext.length > 0
			? "Every model needs a context size before you can save"
			: null);
	/** A model's context is being read from the server; saving waits for it to settle. */
	const detectingContext = [...form.models, modelDraft].some(
		(row) => contextDetection.statusOf(row) === "detecting",
	);

	const allModelsSupportReasoning =
		form.models.length > 0 && form.models.every((model) => model.reasoning);
	const allModelsSupportImages =
		form.models.length > 0 && form.models.every((model) => model.supportsImages);

	const setupGuideLink = (
		<ExternalLink
			href={CUSTOM_PROVIDER_DOCS_URL}
			onOpen={(url) => void os?.methods.openExternal({ url }).catch(() => undefined)}
		>
			Setup guide
			<ExternalLinkIcon className="ml-1 inline size-3" />
		</ExternalLink>
	);

	const cancelOrBack = onBack ? (
		<Button type="button" variant="secondary" disabled={pending} onClick={onBack}>
			Back
		</Button>
	) : (
		<Button type="button" variant="secondary" disabled={pending} onClick={onCancel}>
			Cancel
		</Button>
	);
	const submitButton = (
		<Button
			type="submit"
			disabled={pending || detectingContext}
			data-qa-id="kilo-providers-custom-save"
		>
			{pending || detectingContext ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
			{pending
				? editing
					? "Saving…"
					: "Adding…"
				: detectingContext
					? "Detecting context…"
					: editing
						? "Save changes"
						: "Add AI Provider"}
		</Button>
	);

	return (
		<form onSubmit={submit} className={inline ? "flex min-w-0 flex-col gap-5" : "contents"}>
			{inline ? null : (
				<DialogHeader className="px-4 pt-4 pr-12">
					<DialogTitle>{editing ? "Edit custom provider" : "Add custom AI provider"}</DialogTitle>
					<DialogDescription>
						Add an OpenAI- or Anthropic-compatible endpoint. {setupGuideLink}
					</DialogDescription>
				</DialogHeader>
			)}
			<div className={inline ? "min-w-0" : "scroll-fade-y min-h-0 overflow-y-auto px-4 py-4"}>
				<FieldGroup className="gap-5">
					<FieldGroup className="grid gap-4 sm:grid-cols-2">
						<Field>
							<FieldLabel htmlFor={ids.name}>Provider name</FieldLabel>
							<Input
								id={ids.name}
								value={form.name}
								onChange={(event) =>
									setForm((current) => ({ ...current, name: event.target.value }))
								}
								placeholder="Local vLLM"
								data-qa-id="kilo-providers-custom-name"
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor={ids.npm}>API format</FieldLabel>
							<Select
								items={API_FORMAT_ITEMS}
								value={form.apiFormat}
								onValueChange={(value) => {
									if (value == null) return;
									editConnection((current) => ({
										...current,
										apiFormat: value as CustomAiProviderApiFormat,
									}));
								}}
							>
								<SelectTrigger
									id={ids.npm}
									className="w-full"
									data-qa-id="kilo-providers-custom-npm"
								>
									<SelectValue>
										{(value) =>
											API_FORMAT_ITEMS.find((item) => item.value === value)?.label ?? value
										}
									</SelectValue>
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{API_FORMAT_ITEMS.map((item) => (
											<SelectItem key={item.value} value={item.value}>
												{item.label}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</Field>
					</FieldGroup>

					<Field>
						<FieldLabel htmlFor={ids.url}>Base URL</FieldLabel>
						<Input
							id={ids.url}
							value={form.baseURL}
							onChange={(event) => {
								const value = event.target.value;
								const nextOrigin = urlOrigin(value);
								const leavingOrigin =
									savedOrigin !== undefined &&
									!leftSavedOrigin.current &&
									nextOrigin !== undefined &&
									nextOrigin !== savedOrigin;
								if (leavingOrigin) {
									// Remember the edits made here, so returning restores them, not a stale snapshot.
									savedOriginCredentials.current = {
										headers: form.headers,
										apiKey: form.apiKey,
										apiKeyChanged,
										headerDraft,
									};
									leftSavedOrigin.current = true;
									headersEnteredForOrigin.current = true;
									setApiKeyChanged(false);
									// A header typed for the old server must not be saved to the new one.
									setHeaderDraft(emptyHeader());
									setHeaderDraftError(null);
									setForm((current) =>
										withoutStaleDetectedContexts({
											...current,
											baseURL: value,
											headers: [],
											apiKey: "",
										}),
									);
									return;
								}
								// Back at the saved origin before saving: restore the key and headers as
								// they were when it was left, so a round trip keeps those edits.
								if (leftSavedOrigin.current && nextOrigin === savedOrigin) {
									const restored = savedOriginCredentials.current;
									savedOriginCredentials.current = null;
									leftSavedOrigin.current = false;
									headersEnteredForOrigin.current = false;
									setApiKeyChanged(restored?.apiKeyChanged ?? false);
									setHeaderDraft(restored?.headerDraft ?? emptyHeader());
									setHeaderDraftError(null);
									setForm((current) =>
										withoutStaleDetectedContexts({
											...current,
											baseURL: value,
											headers: restored?.headers ?? [],
											apiKey: restored?.apiKey ?? "",
										}),
									);
									return;
								}
								editConnection((current) => ({ ...current, baseURL: value }));
							}}
							placeholder="https://api.example.com/v1"
							data-qa-id="kilo-providers-custom-url"
						/>
					</Field>

					<Field className="gap-2.5">
						<div className="flex items-center justify-between gap-3">
							<FieldLabel htmlFor={ids.key}>API key</FieldLabel>
							<Badge variant={apiKeyRemovalPending ? "destructive" : "secondary"}>
								{apiKeyRemovalPending
									? "Removal pending"
									: editing && apiKeyChanged
										? "New key"
										: originChanged
											? "Cleared"
											: "Optional"}
							</Badge>
						</div>
						<ApiKeyField
							id={ids.key}
							value={form.apiKey}
							placeholder={editing ? "Enter a new API key" : "Enter an API key"}
							qaId="kilo-providers-custom-key"
							onChange={(value) => {
								setApiKeyChanged(value.trim().length > 0);
								setForm((current) => ({ ...current, apiKey: value }));
							}}
						/>
						<div className="flex items-center justify-between gap-3">
							<FieldDescription className="min-w-0">
								{originChanged
									? "The server's address changed. The saved key and headers won't be sent to the new server; enter a new key or headers if it needs them."
									: apiKeyRemovalPending
										? "Any stored key will be removed when you save."
										: editing
											? "Leave blank to keep the current authentication settings."
											: "Only needed when the endpoint requires authentication."}
							</FieldDescription>
							{editing && !originChanged ? (
								<Button
									type="button"
									variant="ghost"
									size="xs"
									className={
										apiKeyRemovalPending
											? "-mr-1.5 w-auto shrink-0"
											: "text-destructive hover:text-destructive -mr-1.5 w-auto shrink-0"
									}
									onClick={() => {
										setApiKeyChanged(!apiKeyRemovalPending);
										setForm((current) => ({ ...current, apiKey: "" }));
									}}
									data-qa-id="kilo-providers-custom-key-remove"
								>
									{apiKeyRemovalPending ? (
										<RotateCcwIcon data-icon="inline-start" />
									) : (
										<Trash2Icon data-icon="inline-start" />
									)}
									{apiKeyRemovalPending ? "Keep stored key" : "Remove stored key"}
								</Button>
							) : null}
						</div>
					</Field>

					<Separator />

					<FieldSet className="min-w-0 gap-3">
						<div className="flex flex-col gap-1">
							<div className="flex items-center justify-between gap-3">
								<FieldLegend variant="label" className="mb-0">
									Models
								</FieldLegend>
								<ServerModelPicker
									disabled={!contextDetection.available}
									connection={serverConnection(form, connectionInput)}
									addedIds={form.models.map((model) => model.id)}
									onAdd={addServerModels}
								/>
							</div>
							<FieldDescription>
								Load the models this endpoint offers, or add them by ID. Kilo reads each
								model&apos;s context size from llama.cpp and vLLM servers and keeps it up to date
								unless you change it. Without a max output, Kilo reserves a fifth of the context for
								replies, up to 32,000 tokens.
							</FieldDescription>
						</div>
						<div className="border-border overflow-x-auto rounded-lg border">
							<div className="min-w-[38rem]">
								<ModelsTable
									models={form.models}
									allModelsSupportReasoning={allModelsSupportReasoning}
									allModelsSupportImages={allModelsSupportImages}
									editingLimit={editingLimit}
									oversizedOutputRow={oversizedOutputRow}
									contextRequired={contextRequired}
									canDetect={contextDetection.available}
									statusOf={contextDetection.statusOf}
									onUpdateAll={updateAllModels}
									onRowUnmount={handleModelRowUnmount}
									onLimitChange={handleModelLimitChange}
									onLimitBlur={handleModelLimitBlur}
									onDetect={handleDetectModel}
									onUpdateModel={updateModel}
									onRemoveModel={removeModel}
								/>
								<Field data-invalid={Boolean(modelError)} className="border-border gap-0 border-t">
									<FieldLabel htmlFor={ids.modelId} className="sr-only">
										Model ID
									</FieldLabel>
									<div className={MODEL_ROW_LAYOUT}>
										<div>
											<Input
												id={ids.modelId}
												placeholder="e.g. gpt-4.1"
												value={modelDraft.id}
												aria-invalid={
													(Boolean(modelDraftError) && !oversizedOutputRow) || undefined
												}
												onChange={(event) => {
													setModelDraft((current) => ({ ...current, id: event.target.value }));
													showModelError(null);
												}}
												onKeyDown={(event) => {
													if (event.key !== "Enter") return;
													event.preventDefault();
													addModel();
												}}
												data-qa-id="kilo-providers-model-id-input"
											/>
										</div>
										<div>
											<Input
												inputMode="numeric"
												className="tabular-nums"
												placeholder="e.g. 64K"
												aria-label="Context limit for new model"
												{...limitInput(modelDraft, "contextWindow", setModelDraft)}
												data-qa-id="kilo-providers-model-context-input"
											/>
										</div>
										<div>
											<Input
												inputMode="numeric"
												className="tabular-nums"
												placeholder="Auto"
												aria-label="Max output for new model"
												{...limitInput(modelDraft, "maxOutputTokens", setModelDraft)}
												data-qa-id="kilo-providers-model-output-input"
											/>
										</div>
										<div className="flex justify-center">
											<Checkbox
												checked={modelDraft.reasoning}
												onCheckedChange={(checked) =>
													setModelDraft((current) => ({ ...current, reasoning: checked }))
												}
												aria-label="Reasoning support for new model"
												data-qa-id="kilo-providers-model-reasoning-input"
											/>
										</div>
										<div className="flex justify-center">
											<Checkbox
												checked={modelDraft.supportsImages}
												onCheckedChange={(checked) =>
													setModelDraft((current) => ({ ...current, supportsImages: checked }))
												}
												aria-label="Image input support for new model"
												data-qa-id="kilo-providers-model-images-input"
											/>
										</div>
										<div>
											<Button
												type="button"
												variant="outline"
												size="sm"
												className="w-full"
												disabled={!modelDraft.id.trim()}
												onClick={addModel}
												data-qa-id="kilo-providers-add-model"
											>
												<PlusIcon data-icon="inline-start" />
												Add
											</Button>
										</div>
									</div>
									{modelError ? (
										<FieldError className="px-2 pb-2.5">{modelError}</FieldError>
									) : null}
								</Field>
							</div>
						</div>
						{withoutContext.length > 0 ? (
							<Alert data-qa-id="kilo-providers-models-without-context">
								<TriangleAlertIcon aria-hidden="true" className="text-warning" />
								<AlertTitle>
									Context size needed for{" "}
									{withoutContext.length > 3
										? `${withoutContext.length} models`
										: withoutContext.join(", ")}
								</AlertTitle>
								<AlertDescription className="text-xs">
									Kilo uses it to compact long conversations before the server&apos;s limit is
									reached. Detect it from the server with the button in the Context field, or enter
									the size the server runs the model with (for llama.cpp, its{" "}
									<span className="whitespace-nowrap">--ctx-size</span>).
								</AlertDescription>
							</Alert>
						) : null}
					</FieldSet>

					<Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
						<div className="border-border overflow-hidden rounded-lg border">
							<CollapsibleTrigger
								type="button"
								className="group hover:bg-muted flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors"
								data-qa-id="kilo-providers-custom-advanced"
							>
								<div className="min-w-0">
									<p className="text-sm font-medium">Advanced settings</p>
									<p className="text-muted-foreground text-xs">
										Custom request headers
										{form.headers.length ? ` · ${form.headers.length}` : ""}
									</p>
								</div>
								<ChevronDownIcon className="text-muted-foreground size-4 transition-transform group-aria-expanded:rotate-180" />
							</CollapsibleTrigger>
							<CollapsibleContent>
								<Separator />
								<FieldSet className="gap-2 p-3">
									<FieldLegend className="sr-only">Custom headers</FieldLegend>
									<FieldDescription>
										Header values are saved to your configuration. Use {"{env:MY_API_TOKEN}"} for
										secrets.
									</FieldDescription>
									<div className="border-border overflow-hidden rounded-lg border">
										<div className="scroll-fade-y max-h-48 overflow-y-auto">
											<Table className="table-fixed" aria-label="Custom request headers">
												<TableHeader>
													<TableRow>
														<TableHead scope="col" className="w-[40%]">
															Name
														</TableHead>
														<TableHead scope="col">Value</TableHead>
														<TableHead scope="col" className="w-14">
															<span className="sr-only">Actions</span>
														</TableHead>
													</TableRow>
												</TableHeader>
												{form.headers.length > 0 ? (
													<TableBody>
														{form.headers.map((header, index) => (
															<TableRow key={header.rowID}>
																<TableCell
																	className="truncate font-mono text-xs"
																	title={header.key}
																>
																	{header.key}
																</TableCell>
																<TableCell
																	className="truncate font-mono text-xs"
																	title={header.value}
																>
																	{header.value}
																</TableCell>
																<TableCell className="text-center">
																	<Button
																		type="button"
																		variant="ghost"
																		size="icon-xs"
																		aria-label={`Remove header ${index + 1}`}
																		onClick={() =>
																			editConnection((current) => ({
																				...current,
																				headers: current.headers.filter(
																					(_, rowIndex) => rowIndex !== index,
																				),
																			}))
																		}
																		data-qa-id={`kilo-providers-header-remove-${index}`}
																	>
																		<Trash2Icon />
																	</Button>
																</TableCell>
															</TableRow>
														))}
													</TableBody>
												) : null}
											</Table>
										</div>
										<Field
											data-invalid={Boolean(headerDraftError)}
											className="border-border border-t p-2.5"
										>
											<div className={HEADER_ROW_LAYOUT}>
												<Field className="gap-0">
													<FieldLabel htmlFor={ids.headerKey} className="sr-only">
														Header name
													</FieldLabel>
													<Input
														id={ids.headerKey}
														placeholder="e.g. Authorization"
														value={headerDraft.key}
														aria-invalid={Boolean(headerDraftError) || undefined}
														onChange={(event) => {
															setHeaderDraft((current) => ({
																...current,
																key: event.target.value,
															}));
															setHeaderDraftError(null);
														}}
														onKeyDown={(event) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															addHeader();
														}}
														data-qa-id="kilo-providers-header-key-input"
													/>
												</Field>
												<Field className="gap-0">
													<FieldLabel htmlFor={ids.headerValue} className="sr-only">
														Header value
													</FieldLabel>
													<Input
														id={ids.headerValue}
														placeholder="e.g. Bearer {env:API_TOKEN}"
														value={headerDraft.value}
														aria-invalid={Boolean(headerDraftError) || undefined}
														onChange={(event) => {
															setHeaderDraft((current) => ({
																...current,
																value: event.target.value,
															}));
															setHeaderDraftError(null);
														}}
														onKeyDown={(event) => {
															if (event.key !== "Enter") return;
															event.preventDefault();
															addHeader();
														}}
														data-qa-id="kilo-providers-header-value-input"
													/>
												</Field>
												<Button
													type="button"
													variant="outline"
													size="sm"
													className="w-full"
													disabled={!headerDraft.key.trim() || !headerDraft.value.trim()}
													onClick={addHeader}
													data-qa-id="kilo-providers-add-header"
												>
													<PlusIcon data-icon="inline-start" />
													Add
												</Button>
											</div>
											{headerDraftError ? <FieldError>{headerDraftError}</FieldError> : null}
										</Field>
									</div>
								</FieldSet>
							</CollapsibleContent>
						</div>
					</Collapsible>

					{formError ? (
						<Field data-invalid>
							<FieldError>{formError}</FieldError>
						</Field>
					) : null}
				</FieldGroup>
			</div>
			{inline ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<p className="text-muted-foreground text-xs">
						OpenAI- or Anthropic-compatible endpoint. {setupGuideLink}
					</p>
					<div className="ml-auto flex gap-2">
						{cancelOrBack}
						{submitButton}
					</div>
				</div>
			) : (
				<DialogFooter className="m-0 rounded-b-xl px-4 py-3">
					{stepIndicator}
					{cancelOrBack}
					{submitButton}
				</DialogFooter>
			)}
		</form>
	);
}
