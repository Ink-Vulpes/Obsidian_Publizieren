/** Part of a note that can be rendered on its own. Blocks joined with `\n` give the text again. */
export interface MarkdownBlock {
	/** Index of the first line in the note */
	start: number;
	lines: string[];
}

export interface MarkdownNote {
	/** Content between the `---` lines, `null` without properties */
	properties: string | null;
	/** Number of lines the properties take up */
	propertyLines: number;
	blocks: MarkdownBlock[];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^#{1,6}\s/;
const LIST_ITEM = /^([-*+]|\d+[.)])\s/;
const blank = (line: string | undefined) => line !== undefined && line.trim() === '';

export function splitNote(text: string): MarkdownNote {
	const lines = text.split(/\r?\n/);
	const close = lines[0] === '---' ? lines.indexOf('---', 1) : -1;
	const propertyLines = close > 0 ? close + 1 : 0;
	const blocks: MarkdownBlock[] = [];
	let i = propertyLines;
	while (i < lines.length) {
		const start = i;
		while (blank(lines[i])) i++;
		if (i < lines.length) i = blockEnd(lines, i);
		while (blank(lines[i])) i++;
		blocks.push({ start, lines: lines.slice(start, i) });
	}
	return { properties: close > 0 ? lines.slice(1, close).join('\n') : null, propertyLines, blocks };
}

/** Index after the last line of the block starting at `i`, a non-blank line. */
function blockEnd(lines: string[], i: number): number {
	const line = lines[i];
	const fence = FENCE.exec(line)?.[1];
	if (fence) {
		return after(lines, i, l => {
			const mark = FENCE.exec(l)?.[1];
			return mark !== undefined && mark[0] === fence[0] && mark.length >= fence.length && l.trim() === mark;
		});
	}
	for (const mark of ['$$', '%%']) {
		if (line.startsWith(mark) && !line.includes(mark, 2)) return after(lines, i, l => l.includes(mark));
	}
	if (HEADING.test(line)) return i + 1;

	const isItem = LIST_ITEM.test(line);
	for (i++; i < lines.length; i++) {
		if (blank(lines[i])) {
			let next = i;
			while (blank(lines[next])) next++;
			// Indented text after a blank line still belongs to a list item.
			if (!isItem || next >= lines.length || !/^\s/.test(lines[next])) return i;
			i = next;
		} else if (HEADING.test(lines[i]) || FENCE.test(lines[i]) && !/^\s/.test(lines[i]) || LIST_ITEM.test(lines[i])) {
			return i;
		}
	}
	return i;
}

/** Index after the next line that matches, or the end of the text. */
function after(lines: string[], i: number, matches: (line: string) => boolean): number {
	for (i++; i < lines.length; i++) if (matches(lines[i])) return i + 1;
	return i;
}

/** Code blocks and inline code that plugins run as a program when a note is rendered */
const SCRIPT_BLOCK = /^([>\s*+\-\d.)]*(?:`{3,}|~{3,})\s*)(dataviewjs|js-engine|meta-bind-js\S*|jsx:\S*|run-\S+)/gim;

/** Shows scripts as code instead of running them. `keywords` are further names of script blocks. */
export function disableScripts(markdown: string, keywords: string[] = []): string {
	let text = markdown.replace(SCRIPT_BLOCK, '$1js');
	for (const word of keywords) {
		const name = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		text = text.replace(new RegExp(`^([>\\s*+\\-\\d.)]*(?:\`{3,}|~{3,})\\s*)${name}(?=\\s|$)`, 'gim'), '$1js');
	}
	return text.replace(/`(\$=)/g, '`\u200b$1');
}
