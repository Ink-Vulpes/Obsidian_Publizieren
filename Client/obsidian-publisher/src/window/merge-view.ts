import { ButtonComponent, ExtraButtonComponent, setIcon } from 'obsidian';
import { diffLists } from '../utils/diff';
import { splitNote } from '../utils/markdown-blocks';
import type { Choice, Merge } from '../utils/merge';
import { addSourceToggle, createNote, isNote, isSourceShown, renderPart, renderProperties } from './note-preview';
import type { PreviewContext } from './note-preview';
import { busy } from './section';

interface MergeActions {
	cancel(): unknown;
	/** Saves the merged text; throws if that is not possible. */
	apply(text: string): Promise<void>;
}

const HEADING = /^#{1,6}\s+/;
/** More lines of a shared passage than this are left out of the map. */
const MAP_LINES = 8;
/** From this many conflicts on, the map shows them without a label. */
const DENSE = 15;
const CONTEXT = 2;

/** Decides one conflict after the other, next to a map of the whole file. */
export class MergeView {
	private readonly mapEl: HTMLElement;
	private readonly stageEl: HTMLElement;
	private readonly stops: HTMLElement[] = [];
	/** Current conflict; the number of conflicts stands for the finished file. */
	private index: number;
	private editing = false;

	constructor(parent: HTMLElement, private context: PreviewContext, private merge: Merge, private actions: MergeActions) {
		const layout = parent.createDiv({ cls: 'publisher-merge' }).createDiv({ cls: 'publisher-merge-layout' });
		this.mapEl = layout.createDiv({ cls: 'publisher-merge-map', attr: { role: 'group', 'aria-label': 'Karte der Datei' } });
		this.stageEl = layout.createDiv({ cls: 'publisher-merge-stage' });
		this.renderMap();
		const open = merge.nextOpen(-1);
		this.index = open < 0 ? this.count : open;
		this.show(this.index, false);
	}

	private get count(): number { return this.merge.conflicts.length; }

	// ── Map ───────────────────────────────────────────────────────────────────

	private renderMap() {
		this.mapEl.toggleClass('is-dense', this.count > DENSE);
		for (const block of this.merge.blocks) {
			if (block.type === 'equal') {
				this.renderMapText(block.lines);
				continue;
			}
			const index = this.stops.length;
			const stop = this.mapEl.createEl('button', { cls: 'publisher-map-stop' });
			const label = stop.createSpan();
			label.createSpan({ cls: 'publisher-map-word', text: 'Stelle\u00a0' });
			label.createSpan({ text: String(index + 1) });
			stop.createSpan({ cls: 'publisher-map-icon' });
			stop.onclick = () => this.show(index);
			this.stops.push(stop);
		}
	}

	private renderMapText(all: string[]) {
		const lines = all.filter(line => line.trim() !== '');
		if (lines.length === 0) return;
		const el = this.mapEl.createDiv({ cls: 'publisher-map-text' });
		el.style.setProperty('--lines', String(lines.length));
		const cut = lines.length > MAP_LINES;
		const half = MAP_LINES / 2;
		const bars = (part: string[]) => {
			for (const line of part) {
				const bar = el.createDiv({ cls: 'publisher-map-line' });
				bar.toggleClass('mod-heading', HEADING.test(line));
				bar.style.width = `${Math.min(100, 20 + line.length * 1.5)}%`;
			}
		};
		bars(cut ? lines.slice(0, half) : lines);
		if (cut) {
			el.createDiv({ cls: 'publisher-map-line mod-gap' });
			bars(lines.slice(-half));
		}
	}

	private updateMap() {
		this.stops.forEach((stop, i) => {
			const decided = this.merge.choices[i] !== null;
			const current = i === this.index;
			stop.toggleClass('is-decided', decided);
			stop.toggleClass('is-current', current);
			if (current) stop.setAttr('aria-current', 'true');
			else stop.removeAttribute('aria-current');
			stop.setAttr('aria-label', `Stelle ${i + 1}, ${decided ? 'entschieden' : 'offen'}`);
			const icon = stop.querySelector<HTMLElement>('.publisher-map-icon')!;
			icon.empty();
			if (decided) setIcon(icon, 'check');
			if (current) stop.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		});
	}

	// ── Steps ─────────────────────────────────────────────────────────────────

	private show(index: number, focus = true) {
		this.index = index;
		this.editing = index < this.count && this.merge.choices[index]?.kind === 'custom';
		this.render(focus);
	}

	private render(focus: boolean) {
		this.updateMap();
		this.stageEl.empty();
		if (this.index < this.count) this.renderConflict();
		else this.renderResult();
		// The clicked button is gone. Focusing the content instead of an option keeps the
		// keyboard in place without making one version look chosen.
		if (focus) this.stageEl.querySelector<HTMLElement>('.publisher-merge-scroll')?.focus();
	}

	private choose(choice: Choice) {
		this.merge.choices[this.index] = choice;
		const next = this.merge.nextOpen(this.index);
		this.show(next < 0 ? this.count : next);
	}

	private chooseAll(kind: 'local' | 'server') {
		this.merge.choices.fill({ kind });
		this.show(this.count);
	}

	/** Runs `action` on a click, but not on the second half of a double click, which hits the next step. */
	private onSingleClick(el: HTMLElement, action: () => void) {
		el.onclick = e => { if (e.detail < 2) action(); };
	}

	private renderHead(title: string): HTMLElement {
		const { merge, index } = this;
		const head = this.stageEl.createDiv({ cls: 'publisher-merge-head' });
		const text = head.createDiv({ cls: 'publisher-merge-title' });
		text.createDiv({ text: title });
		if (this.count > 0) {
			text.createDiv({ cls: 'publisher-hint', text: `${merge.decided} von ${this.count} entschieden`, attr: { 'aria-live': 'polite' } });
		}
		const last = merge.isComplete ? this.count : this.count - 1;
		if (last < 1) return head;
		new ExtraButtonComponent(head).setIcon('chevron-up').setTooltip('Vorherige Stelle')
			.setDisabled(index === 0).onClick(() => this.show(Math.max(0, this.index - 1)));
		new ExtraButtonComponent(head).setIcon('chevron-down').setTooltip('Nächste Stelle')
			.setDisabled(index >= last).onClick(() => this.show(Math.min(last, this.index + 1)));
		return head;
	}

	private renderFoot(): HTMLElement {
		const foot = this.stageEl.createDiv({ cls: 'publisher-merge-foot' });
		new ButtonComponent(foot).setButtonText('Abbrechen').onClick(() => this.actions.cancel()).buttonEl.addClass('mod-first');
		return foot;
	}

	private renderConflict() {
		const { merge, index } = this;
		const conflict = merge.conflicts[index];
		const choice = merge.choices[index];
		const position = merge.blocks.indexOf(conflict);
		const linesAt = (i: number) => {
			const block = merge.blocks[i];
			return block?.type === 'equal' ? block.lines : [];
		};

		const heading = this.headingBefore(position);
		this.renderHead(`Stelle ${index + 1} von ${this.count}${heading ? `: ${heading}` : ''}`);
		const el = this.stageEl.createDiv({ cls: 'publisher-merge-scroll', attr: { tabindex: '-1' } });
		const filled = (lines: string[]) => lines.filter(line => line.trim() !== '');
		this.renderContext(el, filled(linesAt(position - 1)).slice(-CONTEXT));

		const words = markWords(conflict.local, conflict.server);
		this.renderOption(el, 'Dieses Gerät', 'monitor', conflict.local, words.local, 'local', choice);
		this.renderOption(el, 'Server', 'cloud', conflict.server, words.server, 'server', choice);

		const more = el.createDiv({ cls: 'publisher-merge-more' });
		if (merge.canKeepBoth(index)) {
			const both = new ButtonComponent(more).setButtonText('Beide behalten').buttonEl;
			both.toggleClass('is-chosen', choice?.kind === 'both');
			both.setAttr('aria-pressed', String(choice?.kind === 'both'));
			this.onSingleClick(both, () => this.choose({ kind: 'both' }));
		}
		const edit = new ButtonComponent(more).setButtonText('Selbst bearbeiten').buttonEl;
		edit.toggleClass('is-chosen', choice?.kind === 'custom');
		edit.setAttr('aria-expanded', String(this.editing));
		this.onSingleClick(edit, () => {
			this.editing = !this.editing;
			this.render(true);
			this.stageEl.querySelector('textarea')?.focus();
		});
		if (this.editing) this.renderEditor(el);

		this.renderContext(el, filled(linesAt(position + 1)).slice(0, CONTEXT));

		const foot = this.renderFoot();
		if (this.count > 1) {
			new ButtonComponent(foot).setButtonText('Alles von diesem Gerät').onClick(() => this.chooseAll('local'));
			new ButtonComponent(foot).setButtonText('Alles vom Server').onClick(() => this.chooseAll('server'));
		}
	}

	private headingBefore(position: number): string {
		for (let i = position - 1; i >= 0; i--) {
			const block = this.merge.blocks[i];
			const lines = block.type === 'equal' ? block.lines : block.local;
			const heading = [...lines].reverse().find(line => HEADING.test(line));
			if (heading) return heading.replace(HEADING, '');
		}
		return '';
	}

	private renderContext(parent: HTMLElement, lines: string[]) {
		if (lines.length > 0) parent.createDiv({ cls: 'publisher-merge-context', text: lines.join('\n') });
	}

	private renderOption(
		parent: HTMLElement, name: string, icon: string, lines: string[], parts: Part[],
		kind: 'local' | 'server', choice: Choice | null,
	) {
		const chosen = choice?.kind === kind;
		const option = parent.createEl('button', { cls: 'publisher-merge-option', attr: { 'aria-pressed': String(chosen) } });
		option.toggleClass('is-chosen', chosen);
		const label = option.createDiv({ cls: 'publisher-merge-label' });
		setIcon(label.createSpan(), icon);
		label.createSpan({ text: name });
		const text = option.createDiv({ cls: 'publisher-merge-lines' });
		if (lines.every(line => line.trim() === '')) {
			text.createSpan({ cls: 'publisher-merge-empty', text: lines.length === 0 ? 'Hier steht nichts' : 'Nur Leerzeilen' });
		} else {
			for (const part of parts) text.createSpan({ cls: part.marked ? 'publisher-merge-word' : '', text: part.text });
		}
		this.onSingleClick(option, () => this.choose({ kind }));
	}

	private renderEditor(parent: HTMLElement) {
		const { merge, index } = this;
		const el = parent.createDiv({ cls: 'publisher-merge-custom' });
		const editor = el.createEl('textarea', { attr: { 'aria-label': 'Eigener Text für diese Stelle' } });
		editor.value = merge.drafts[index] ?? merge.linesOf(index).join('\n');
		editor.rows = Math.min(12, editor.value.split('\n').length + 1);
		editor.oninput = () => {
			merge.drafts[index] = editor.value;
			// An own text that is already in use changes along with what is typed.
			if (merge.choices[index]?.kind === 'custom') merge.choices[index] = { kind: 'custom', text: editor.value };
		};
		new ButtonComponent(el).setButtonText('Diesen Text verwenden').setCta()
			.onClick(() => {
				merge.drafts[index] = editor.value;
				this.choose({ kind: 'custom', text: editor.value });
			});
	}

	private renderResult() {
		const { merge } = this;
		const head = this.renderHead('Fertige Datei');
		const el = this.stageEl.createDiv({ cls: 'publisher-merge-scroll', attr: { tabindex: '-1' } });
		const result = merge.result();
		el.createDiv({
			cls: 'publisher-hint',
			text: this.count === 0
				? 'Der Text ist auf beiden Seiten gleich, nur die Zeilenenden unterscheiden sich.'
				: 'Grün sind die Stellen, die du entschieden hast. Klicke auf eine, um sie zu ändern.',
		});
		if (/\.(json|canvas)$/i.test(this.context.path) && !isJson(result)) {
			el.createDiv({ cls: 'publisher-error', text: 'Das Ergebnis ist kein gültiges JSON. Die Datei lässt sich so wahrscheinlich nicht mehr öffnen.' });
		}

		const text = el.createDiv();
		const render = () => {
			text.empty();
			if (isNote(this.context.path, result) && !isSourceShown()) void this.renderNote(text, result);
			else this.renderSource(text);
		};
		if (isNote(this.context.path, result)) addSourceToggle(head, render);
		render();

		const apply = new ButtonComponent(this.renderFoot()).setButtonText('Übernehmen').setCta();
		apply.onClick(() => busy(apply, () => this.actions.apply(result)));
	}

	/** The finished note as Obsidian shows it, with the blocks marked that contain a decision. */
	private async renderNote(parent: HTMLElement, result: string) {
		const { merge, context } = this;
		// Conflict each line of the result comes from, -1 for shared lines
		let index = 0;
		const origin = merge.blocks.flatMap(b => {
			if (b.type === 'equal') return b.lines.map(() => -1);
			const conflict = index++;
			return merge.linesOf(conflict).map(() => conflict);
		});
		const lines = result.split(/\r?\n/);
		const conflictIn = (start: number, count: number) => {
			for (let i = start; i < start + count; i++) if (origin[i] >= 0 && lines[i].trim() !== '') return origin[i];
			return -1;
		};

		const el = createNote(parent, context);
		const note = splitNote(result);
		if (note.properties !== null) {
			const conflict = conflictIn(0, note.propertyLines);
			const part = el.createDiv();
			renderProperties(part, note.properties, note.properties);
			if (conflict >= 0) this.linkToConflict(part, conflict);
		}
		const parts: { conflict: number; lines: string[] }[] = [];
		for (const block of note.blocks) {
			const conflict = conflictIn(block.start, block.lines.length);
			const last = parts[parts.length - 1];
			if (last?.conflict === conflict) last.lines.push(...block.lines);
			else parts.push({ conflict, lines: [...block.lines] });
		}
		// The result may contain scripts from the server that were never opened here.
		const known = splitNote(merge.local).blocks.map(b => b.lines.join('\n').trim());
		for (const { conflict, lines: content } of parts) {
			const markdown = content.join('\n');
			const trusted = conflict < 0 || known.includes(markdown.trim());
			const part = await renderPart(el, context, markdown, trusted, conflict < 0 ? '' : 'publisher-note-change mod-insert');
			if (conflict >= 0) this.linkToConflict(part, conflict);
		}
	}

	private linkToConflict(el: HTMLElement, index: number) {
		el.addClass('publisher-note-change', 'mod-insert', 'mod-clickable');
		el.setAttr('title', `Stelle ${index + 1} ändern`);
		el.addEventListener('click', e => {
			if (!(e.target as HTMLElement).closest('a, button, summary')) this.show(index);
		});
	}

	private renderSource(parent: HTMLElement) {
		const { merge } = this;
		const text = parent.createDiv({ cls: 'publisher-merge-result' });
		let index = 0;
		for (const block of merge.blocks) {
			if (block.type === 'equal') {
				text.createDiv({ text: block.lines.join('\n') || '\u00a0' });
				continue;
			}
			const target = index++;
			const lines = merge.linesOf(target);
			const chosen = text.createDiv({ cls: 'publisher-merge-chosen', attr: { title: `Stelle ${target + 1} ändern` } });
			if (lines.length > 0) chosen.setText(lines.join('\n') || '\u00a0');
			else chosen.createSpan({ cls: 'publisher-merge-empty', text: 'Hier steht nichts' });
			chosen.onclick = () => this.show(target);
		}
	}
}

interface Part { text: string; marked: boolean }

/** Both texts in parts, with the words marked that the other one does not have. */
function markWords(local: string[], server: string[]): { local: Part[]; server: Part[] } {
	const split = (lines: string[]) => lines.join('\n').split(/(\s+)/).filter(word => word !== '');
	const diff = diffLists(split(server), split(local));
	const shared = diff.filter(d => d.type === 'equal' && d.item.trim() !== '').length;
	const side = (own: 'insert' | 'delete'): Part[] => diff
		.filter(d => d.type === 'equal' || d.type === own)
		// Without anything in common there is no word to point out.
		.map(d => ({ text: d.item, marked: shared > 0 && d.type === own && d.item.trim() !== '' }));
	return { local: side('insert'), server: side('delete') };
}

function isJson(text: string): boolean {
	try {
		JSON.parse(text);
		return true;
	} catch {
		return false;
	}
}
