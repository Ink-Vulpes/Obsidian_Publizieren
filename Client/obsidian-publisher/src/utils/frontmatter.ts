export function toggleFrontmatterBool(content: string, field: string): string {
	const bom = content.startsWith('﻿') ? '﻿' : '';
	const c = content.startsWith('﻿') ? content.slice(1) : content;

	if (!c.startsWith('---')) {
		// No frontmatter — prepend one
		return `${bom}---\n${field}: true\n---\n${c}`;
	}

	const afterOpen = c.slice(3);
	const endIdx = afterOpen.indexOf('\n---');
	if (endIdx === -1) {
		return `${bom}---\n${field}: true\n---\n${c.slice(3)}`;
	}

	const fm = afterOpen.slice(0, endIdx);
	const rest = afterOpen.slice(endIdx); // includes \n---

	const lines = fm.split('\n');
	const prefix = `${field}:`;
	const idx = lines.findIndex(l => l.trim().toLowerCase().startsWith(prefix.toLowerCase()));

	if (idx === -1) {
		// Field not present — add it as true
		lines.push(`${field}: true`);
	} else {
		const current = lines[idx].split(':').slice(1).join(':').trim().toLowerCase() === 'true';
		lines[idx] = `${field}: ${current ? 'false' : 'true'}`;
	}

	return `${bom}---${lines.join('\n')}${rest}`;
}

export function getFrontmatterBool(content: string, field: string): boolean {
	const c = content.startsWith('﻿') ? content.slice(1) : content;
	if (!c.startsWith('---')) return false;
	const afterOpen = c.slice(3);
	const endIdx = afterOpen.indexOf('\n---');
	if (endIdx === -1) return false;
	const fm = afterOpen.slice(0, endIdx);
	const prefix = `${field}:`;
	for (const line of fm.split('\n')) {
		if (line.trim().toLowerCase().startsWith(prefix.toLowerCase())) {
			return line.split(':').slice(1).join(':').trim().toLowerCase() === 'true';
		}
	}
	return false;
}
