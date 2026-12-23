import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";

/** Opens the original Slack thread or Jira issue. */
export function SourceLink({ url }: { readonly url: string }) {
	const os = useDomainObject(KernelOs);
	const [failed, setFailed] = useState(false);
	const open = async () => {
		setFailed(false);
		const opened = await os?.methods.openExternal({ url }).catch(() => false);
		if (!opened) setFailed(true);
	};
	return (
		<div className="-mr-1.5 flex shrink-0 flex-col items-end">
			<Button
				size="xs"
				variant="ghost"
				className="text-muted-foreground"
				disabled={!os}
				onClick={() => void open()}
			>
				{url.includes("/browse/") ? url.split("/").at(-1) : "Thread"}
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
