import { MAX_LINES, lineDiff, withContext } from '../utils/diff';
import type { DiffLine } from '../utils/diff';

const MARKER = { insert: '+', delete: '−', equal: ' ' };

/** Unified line diff; a missing side counts as empty. */
export function renderDiff(parent: HTMLElement, oldText: string | null, newText: string | null) {
	if (oldText === newText || (!oldText && !newText)) {
		parent.createDiv({ cls: 'publisher-hint', text: 'Kein Unterschied im Inhalt.' });
		return;
	}
	const whole = (type: DiffLine['type'], text: string): DiffLine[] =>
		text.split('\n').slice(0, MAX_LINES).map(line => ({ type, text: line }));
	const lines = !oldText ? whole('insert', newText!)
		: !newText ? whole('delete', oldText)
		: withContext(lineDiff(oldText, newText));

	const diff = parent.createDiv({ cls: 'publisher-diff' });
	for (const line of lines) {
		if (line.type === 'gap') {
			diff.createDiv({
				cls: 'publisher-diff-gap',
				text: `${line.count} unveränderte ${line.count === 1 ? 'Zeile' : 'Zeilen'}`,
			});
			continue;
		}
		const row = diff.createDiv({ cls: `publisher-diff-line mod-${line.type}` });
		row.createSpan({ cls: 'publisher-diff-marker', text: MARKER[line.type] });
		row.createSpan({ cls: 'publisher-diff-text', text: line.text });
	}
	const longest = Math.max(oldText?.split('\n').length ?? 0, newText?.split('\n').length ?? 0);
	if (longest > MAX_LINES) {
		parent.createDiv({ cls: 'publisher-hint', text: `Verglichen werden nur die ersten ${MAX_LINES} von ${longest} Zeilen.` });
	}
}
