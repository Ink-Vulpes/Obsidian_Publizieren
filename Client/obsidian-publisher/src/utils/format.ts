export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	const kb = bytes / 1024;
	const [value, unit] = kb < 1024 ? [kb, 'KB'] : [kb / 1024, 'MB'];
	return `${value.toLocaleString('de-DE', { maximumFractionDigits: 1 })} ${unit}`;
}

/** Rounded, because it is only used for estimates. */
export function formatDuration(seconds: number): string {
	if (seconds < 5) return 'wenige Sekunden';
	if (seconds < 55) return `etwa ${Math.ceil(seconds / 5) * 5} Sekunden`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return minutes <= 1 ? 'etwa 1 Minute' : `etwa ${minutes} Minuten`;
	const rest = minutes % 60;
	return `etwa ${Math.floor(minutes / 60)} Std.${rest > 0 ? ` ${rest} Min.` : ''}`;
}
