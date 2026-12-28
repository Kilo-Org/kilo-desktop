import { WORKSPACE_TINT } from "./desktop-background";

/** Vertical offsets of the overlapping bands; each overlap deepens the colour towards the bottom. */
const BAND_OFFSETS = [85, 107, 129, 151, 173];

/** The Waves background: an SVG layer, since CSS gradients can't draw curves in the workspace's colour. */
export function DesktopWaves() {
	return (
		<svg
			viewBox="0 0 400 190"
			preserveAspectRatio="none"
			className="pointer-events-none absolute inset-0 size-full"
			aria-hidden
			data-qa-id="desktop-waves"
		>
			{BAND_OFFSETS.map((y) => (
				<path
					key={y}
					d={`M0 ${y}C90 ${y - 38} 150 ${y + 30} 230 ${y - 4}S350 ${y - 32} 400 ${y + 6}V190H0Z`}
					fill={WORKSPACE_TINT}
					fillOpacity={0.05}
				/>
			))}
		</svg>
	);
}
