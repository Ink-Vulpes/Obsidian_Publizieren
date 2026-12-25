import { ExtraButtonComponent, MarkdownRenderer, parseYaml, setIcon } from 'obsidian';
import type { App, Component } from 'obsidian';
import { diffLists } from '../utils/diff';
import type { DiffLine } from '../utils/diff';
import { disableScripts, splitNote } from '../utils/markdown-blocks';
import type { MarkdownBlock } from '../utils/markdown-blocks';
import { renderDiff } from './diff-view';

export interface PreviewContext {
	app: App;
	/** Owns what plugins add to the rendered note; unloaded with the preview */
	component: Component;
	/** Links and embeds are resolved from here */
	path: string;
}

type ChangeType = DiffLine['type'];

/** Which view of notes was used last; shared by all previews until Obsidian is closed. */
let showSource = false;

/** Notes can be shown as in Obsidian. Drawings are notes too, but their text is only data. */
export function isNote(path: string, ...texts: (string | null)[]): boolean {
	return /\.md$/i.test(path) && !texts.some(text => text && /^excalidraw-plugin:/m.test(splitNote(text).properties ?? ''));
}

/** Button that switches between rendered note and source. */
export function addSourceToggle(parent: HTMLElement, onChange: () => void) {
	const button = new ExtraButtonComponent(parent);
	const update = () => button
		.setIcon(showSource ? 'book-open' : 'code')
		.setTooltip(showSource ? 'Als Notiz anzeigen' : 'Quelltext anzeigen');
	update();
	button.onClick(() => {
		showSource = !showSource;
		update();
		onChange();
	});
}

export function isSourceShown(): boolean { return showSource; }

/**
 * Changes of a file: notes as Obsidian shows them, everything else as source.
 * `own` is the side that is already in this vault; scripts of the other one are not run.
 */
export function renderChange(
	bar: HTMLElement, parent: HTMLElement, context: PreviewContext,
	oldText: string | null, newText: string | null, own: 'old' | 'new' | null,
) {
	const el = parent.createDiv();
	const note = isNote(context.path, oldText, newText) && oldText !== newText;
	const render = () => {
		el.empty();
		if (note && !showSource) void renderNoteDiff(el, context, oldText, newText, own);
		else renderDiff(el, oldText, newText);
	};
	if (note) addSourceToggle(bar, render);
	render();
}

async function renderNoteDiff(
	parent: HTMLElement, context: PreviewContext,
	oldText: string | null, newText: string | null, own: 'old' | 'new' | null,
) {
	const old = splitNote(oldText ?? ''), neu = splitNote(newText ?? '');
	const el = createNote(parent, context);
	if (old.properties !== null || neu.properties !== null) renderProperties(el, old.properties, neu.properties);

	const key = (block: MarkdownBlock) => block.lines.join('\n').trim();
	const filled = (blocks: MarkdownBlock[]) => blocks.filter(b => key(b) !== '');
	const oldBlocks = filled(old.blocks), newBlocks = filled(neu.blocks);

	// Neighbouring blocks are rendered together; of a change, the old version comes first.
	const runs: Record<ChangeType, MarkdownBlock[]>[] = [];
	let o = 0, n = 0;
	for (const { type } of diffLists(oldBlocks.map(key), newBlocks.map(key))) {
		let run = runs[runs.length - 1];
		if (!run || (type === 'equal') !== run.equal.length > 0) runs.push(run = { equal: [], delete: [], insert: [] });
		if (type !== 'insert') o++;
		if (type !== 'delete') n++;
		run[type].push(type === 'delete' ? oldBlocks[o - 1] : newBlocks[n - 1]);
	}
	if (runs.every(run => run.equal.length > 0) && old.properties === neu.properties) {
		parent.createDiv({ cls: 'publisher-hint', text: 'Nur Leerzeilen oder Zeilenenden unterscheiden sich.' });
	}
	for (const run of runs) {
		for (const type of ['equal', 'delete', 'insert'] as const) {
			if (run[type].length === 0) continue;
			const trusted = own !== null && (type === 'equal' || (type === 'insert' ? own === 'new' : own === 'old'));
			for (const markdown of type === 'equal' ? [join(run.equal)] : separateComments(run[type])) {
				await renderPart(el, context, markdown, trusted, type === 'equal' ? '' : `publisher-note-change mod-${type}`);
			}
		}
	}
	if (oldText !== null && newText !== null) el.querySelector('.publisher-note-change')?.scrollIntoView({ block: 'nearest' });
}

const join = (blocks: MarkdownBlock[]) => blocks.map(b => b.lines.join('\n')).join('\n');

/** Text of the blocks with comments on their own, as they are only visible when rendered alone. */
function separateComments(blocks: MarkdownBlock[]): string[] {
	const isComment = (block?: MarkdownBlock) => !!block?.lines.find(line => line.trim())?.startsWith('%%');
	const parts: MarkdownBlock[][] = [];
	blocks.forEach((block, i) => {
		if (i === 0 || isComment(block) || isComment(blocks[i - 1])) parts.push([]);
		parts[parts.length - 1].push(block);
	});
	return parts.map(join);
}

/** Element that looks like a note in reading view; links in it can be followed. */
export function createNote(parent: HTMLElement, { app, path }: PreviewContext): HTMLElement {
	const el = parent.createDiv({ cls: 'publisher-note markdown-rendered' });
	el.addEventListener('click', e => {
		const link = (e.target as HTMLElement).closest('a.internal-link');
		if (!link) return;
		e.preventDefault();
		void app.workspace.openLinkText(link.getAttribute('data-href') ?? link.getAttribute('href') ?? '', path, 'tab');
	});
	return el;
}

export async function renderPart(
	parent: HTMLElement, { app, component, path }: PreviewContext, markdown: string, trusted: boolean, cls = '',
): Promise<HTMLElement> {
	const el = parent.createDiv({ cls });
	const keyword = (app as any).plugins?.plugins?.dataview?.settings?.dataviewJsKeyword;
	await MarkdownRenderer.render(app, trusted ? markdown : disableScripts(markdown, keyword ? [keyword] : []), el, path, component);
	// A preview must not suggest that tasks can be ticked here.
	for (const box of Array.from(el.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))) box.disabled = true;
	// Comments and the like are invisible in Obsidian, but as a change they have to be seen.
	if (cls && !el.textContent?.trim() && !el.querySelector('img, svg, canvas, video, audio, iframe, input, hr, .internal-embed')) {
		el.empty();
		el.createEl('pre', { cls: 'publisher-note-hidden', text: markdown.trim() });
	}
	return el;
}

// ── Properties ────────────────────────────────────────────────────────────────

/** Properties as in Obsidian, with removed and added values marked. */
export function renderProperties(parent: HTMLElement, oldYaml: string | null, newYaml: string | null) {
	const old = parseProperties(oldYaml), neu = parseProperties(newYaml);
	if (!old || !neu) {
		// Obsidian shows invalid properties as text as well.
		if (oldYaml !== newYaml && oldYaml) parent.createEl('pre', { cls: 'publisher-note-change mod-delete', text: oldYaml });
		if (newYaml) parent.createEl('pre', { cls: oldYaml === newYaml ? '' : 'publisher-note-change mod-insert', text: newYaml });
		return;
	}
	const keys = [...new Set([...neu.keys(), ...old.keys()])];
	if (keys.length === 0) return;
	const el = parent.createDiv({ cls: 'publisher-properties' });
	el.createDiv({ cls: 'publisher-properties-title', text: 'Eigenschaften' });
	for (const key of keys) {
		const same = old.has(key) && neu.has(key) && JSON.stringify(old.get(key)) === JSON.stringify(neu.get(key));
		if (same) renderProperty(el, key, neu.get(key), 'equal');
		else {
			if (old.has(key)) renderProperty(el, key, old.get(key), 'delete');
			if (neu.has(key)) renderProperty(el, key, neu.get(key), 'insert');
		}
	}
}

/** `null` if the YAML is invalid. */
function parseProperties(yaml: string | null): Map<string, unknown> | null {
	if (!yaml?.trim()) return new Map();
	try {
		const data = parseYaml(yaml);
		return data && typeof data === 'object' && !Array.isArray(data) ? new Map(Object.entries(data)) : null;
	} catch {
		return null;
	}
}

function renderProperty(parent: HTMLElement, key: string, value: unknown, type: ChangeType) {
	const row = parent.createDiv({ cls: 'publisher-property' });
	if (type !== 'equal') row.addClass('publisher-note-change', `mod-${type}`);
	const name = row.createDiv({ cls: 'publisher-property-key' });
	setIcon(name.createSpan(), propertyIcon(key, value));
	name.createSpan({ text: key });
	const el = row.createDiv({ cls: 'publisher-property-value' });
	if (typeof value === 'boolean') {
		const box = el.createEl('input', { type: 'checkbox', attr: { 'aria-label': key } });
		box.checked = value;
		box.disabled = true;
	} else if (Array.isArray(value)) {
		for (const item of value) el.createSpan({ cls: 'publisher-property-pill', text: asText(item) });
	} else {
		el.setText(asText(value));
	}
}

function asText(value: unknown): string {
	if (value === null || value === undefined) return '';
	return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function propertyIcon(key: string, value: unknown): string {
	if (key === 'tags') return 'tags';
	if (key === 'aliases') return 'forward';
	if (Array.isArray(value)) return 'list';
	if (typeof value === 'boolean') return 'check-square';
	if (typeof value === 'number') return 'binary';
	if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value)) return 'calendar';
	return 'text';
}
