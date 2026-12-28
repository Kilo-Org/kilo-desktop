import type { ComponentProps, ReactNode } from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { cn } from "@kilo-desktop/ui/lib/utils";

/** Links on the source's own site can be relative, and mean nothing here. */
function DescriptionLink({ href, children }: ComponentProps<"a">) {
	const os = useDomainObject(KernelOs);
	if (!os || !href || !/^https?:\/\//i.test(href)) return <span>{children}</span>;
	return (
		<ExternalLink
			href={href}
			className="text-info underline-offset-2 hover:underline"
			onOpen={(url) => void os.methods.openExternal({ url }).catch(() => false)}
		>
			{children}
		</ExternalLink>
	);
}

/** One size for every level: the title above is the only heading a preview needs. */
function DescriptionHeading({ children }: { readonly children?: ReactNode }) {
	return <h4 className="mt-3 mb-1 font-semibold first:mt-0">{children}</h4>;
}

const components: NonNullable<ComponentProps<typeof MarkdownContent>["components"]> = {
	h1: DescriptionHeading,
	h2: DescriptionHeading,
	h3: DescriptionHeading,
	h4: DescriptionHeading,
	h5: DescriptionHeading,
	h6: DescriptionHeading,
	// GitHub and Jira both keep an author's single line breaks.
	p: ({ children }) => <p className="my-2 whitespace-pre-line first:mt-0 last:mb-0">{children}</p>,
	a: ({ href, children }) => <DescriptionLink href={href}>{children}</DescriptionLink>,
	// The app does not load remote images.
	img: ({ alt }) => (alt ? <span className="text-muted-foreground">{alt}</span> : null),
};

/** The Markdown that someone wrote in a pull request or issue. */
export function Description({
	text,
	className,
}: {
	readonly text: string;
	readonly className?: string;
}) {
	return (
		<blockquote className={cn("wrap-anywhere", className)}>
			<MarkdownContent text={text} components={components} />
		</blockquote>
	);
}
