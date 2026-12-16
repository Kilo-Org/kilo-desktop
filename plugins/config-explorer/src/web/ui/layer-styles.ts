import type { LayerId, LayerStatus, PermissionAction } from "../model/precedence";

export const LAYER_BADGE_CLASS: Record<LayerId, string> = {
	builtin: "border-border bg-muted text-muted-foreground",
	"user-global": "border-info/30 bg-info-surface text-info",
	project: "border-success/30 bg-success-surface text-success",
	"config-dir": "border-primary/30 bg-primary-soft text-primary-soft-foreground",
	"inline-content": "border-warning/30 bg-warning-surface text-warning",
	agent: "border-chart-5/30 bg-chart-5/15 text-chart-5",
	session: "border-chart-4/30 bg-chart-4/15 text-chart-4",
	"runtime-approved": "border-dashed border-destructive/35 bg-destructive/10 text-destructive",
};

export const LAYER_RANK: Record<LayerId, number> = {
	builtin: 1,
	"user-global": 2,
	project: 3,
	"config-dir": 4,
	"inline-content": 5,
	agent: 6,
	session: 7,
	"runtime-approved": 8,
};

export const LAYER_SHORT_LABEL: Record<LayerId, string> = {
	builtin: "Built-in",
	"user-global": "User global",
	project: "Project",
	"config-dir": "KILO_CONFIG_DIR",
	"inline-content": "KILO_CONFIG_CONTENT",
	agent: "Agent",
	session: "session.permission",
	"runtime-approved": "Runtime approved",
};

export const ACTION_BADGE_CLASS: Record<PermissionAction, string> = {
	allow: "border-success/30 bg-success-surface text-success",
	ask: "border-warning/30 bg-warning-surface text-warning",
	deny: "border-destructive/30 bg-destructive/10 text-destructive",
};

export const LAYER_STATUS_LABEL: Record<LayerStatus, string> = {
	active: "Active",
	empty: "Empty",
	absent: "Absent on disk",
	unselected: "Not selected",
	error: "Error",
	"runtime-only": "Runtime only",
};

export function formatCompactValue(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (typeof value === "number" || typeof value === "boolean" || value === null) {
		return String(value);
	}
	try {
		return JSON.stringify(value, undefined, 2);
	} catch {
		return String(value);
	}
}
