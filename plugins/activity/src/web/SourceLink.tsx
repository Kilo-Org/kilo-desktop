import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";

function describe(url: string) {
	const last = url.split("/").at(-1);
	if (url.includes("/browse/")) return { id: "issue", label: `Open ${last}` };
	if (url.startsWith("https://github.com/")) return { id: "github", label: `Open #${last}` };
	return { id: "thread", label: "Open thread" };
}

/** Opens the original Slack thread, Jira issue or GitHub item. */
export function SourceLink({ url }: { readonly url: string }) {
	const os = useDomainObject(KernelOs);
	const { id, label } = describe(url);
	const [failed, setFailed] = useState(false);
	const open = async () => {
		setFailed(false);
		const opened = await os?.methods.openExternal({ url }).catch(() => false);
		if (!opened) setFailed(true);
	};
	return (
		<div className="flex min-w-0 flex-col items-start gap-1">
			<Button
				size="sm"
				variant="outline"
				className="max-w-full"
				data-qa-id={`activity-open-${id}`}
				disabled={!os}
				onClick={() => void open()}
			>
				<span className="truncate">{label}</span>
				<ArrowUpRightIcon data-icon="inline-end" aria-hidden />
			</Button>
			{failed && (
				<p role="alert" className="text-destructive px-2 text-xs">
					Could not open the link. Try again.
				</p>
			)}
		</div>
	);
}
