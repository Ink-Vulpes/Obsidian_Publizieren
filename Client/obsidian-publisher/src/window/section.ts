import { ButtonComponent, Component, ExtraButtonComponent, Modal, Notice, Setting } from 'obsidian';
import type { App } from 'obsidian';
import type ObsidianPublisher from '../main';
import type { PreviewContext } from './note-preview';
import type { PublisherView } from './PublisherView';

/** One page of the plugin window. It is created on first use and refreshed whenever it is shown. */
export abstract class Section {
	readonly el: HTMLElement;
	protected readonly actionsEl: HTMLElement;
	protected readonly bodyEl: HTMLElement;
	private loads = 0;
	private previewOwner: Component | null = null;

	constructor(
		protected plugin: ObsidianPublisher,
		protected view: PublisherView,
		parent: HTMLElement,
		title: string,
	) {
		this.el = parent.createDiv({ cls: 'publisher-section' });
		const header = this.el.createDiv({ cls: 'publisher-section-header' });
		header.createDiv({ cls: 'publisher-section-title', text: title, attr: { role: 'heading', 'aria-level': '2' } });
		this.actionsEl = header.createDiv({ cls: 'publisher-section-actions' });
		this.bodyEl = this.el.createDiv({ cls: 'publisher-section-body' });
	}

	protected get app(): App { return this.plugin.app; }
	protected get api() { return this.plugin.api; }

	/** For the next file preview. What the previous one rendered is released. */
	protected previewContext(path: string): PreviewContext {
		if (this.previewOwner) this.view.removeChild(this.previewOwner);
		this.previewOwner = this.view.addChild(new Component());
		return { app: this.app, component: this.previewOwner, path };
	}

	abstract refresh(): Promise<void> | void;

	/** Called while a sync runs and once after it ended. */
	onProgress(): void { /* most sections do not depend on a running sync */ }

	/** Called after a sync ended while the section is shown. */
	onSyncDone(): void { /* see above */ }

	protected addIconAction(icon: string, tooltip: string, onClick: () => unknown): ExtraButtonComponent {
		return new ExtraButtonComponent(this.actionsEl).setIcon(icon).setTooltip(tooltip).onClick(onClick);
	}

	protected addAction(text: string, onClick: () => unknown): ButtonComponent {
		return new ButtonComponent(this.actionsEl).setButtonText(text).onClick(onClick);
	}

	/** Loads data into `target`, with loading and error state. Only the latest call renders. */
	protected async load<T>(target: HTMLElement, fetch: () => Promise<T>, render: (data: T) => void): Promise<void> {
		const load = ++this.loads;
		target.empty();
		emptyState(target, 'Lädt …');
		let data: T;
		try {
			data = await fetch();
		} catch (e) {
			if (load !== this.loads) return;
			target.empty();
			const state = emptyState(target, (e as Error).message, 'publisher-error');
			new ButtonComponent(state).setButtonText('Erneut versuchen').onClick(() => this.refresh());
			return;
		}
		if (load !== this.loads) return;
		target.empty();
		render(data);
	}
}

/** List on the left, details of the selected entry on the right (one at a time when narrow). */
export class SplitPane {
	readonly listEl: HTMLElement;
	private readonly rootEl: HTMLElement;
	private readonly detailEl: HTMLElement;
	private activeRow: HTMLElement | null = null;

	constructor(parent: HTMLElement, private hint: string) {
		this.rootEl = parent.createDiv({ cls: 'publisher-split' });
		this.listEl = this.rootEl.createDiv({ cls: 'publisher-split-list' });
		this.detailEl = this.rootEl.createDiv({ cls: 'publisher-split-detail' });
		this.close();
	}

	/** Clears the detail pane, marks `row` as selected and returns the element to fill. */
	open(row: HTMLElement | null, title: string): HTMLElement {
		this.activeRow?.removeClass('is-active');
		this.activeRow = row;
		row?.addClass('is-active');
		this.rootEl.addClass('is-detail-open');
		this.detailEl.empty();
		const header = this.detailEl.createDiv({ cls: 'publisher-detail-header' });
		new ExtraButtonComponent(header).setIcon('arrow-left').setTooltip('Zurück zur Liste')
			.onClick(() => this.rootEl.removeClass('is-detail-open'))
			.extraSettingsEl.addClass('publisher-detail-back');
		header.createDiv({ cls: 'publisher-detail-title', text: title });
		return this.detailEl.createDiv({ cls: 'publisher-detail-body' });
	}

	close() {
		this.activeRow?.removeClass('is-active');
		this.activeRow = null;
		this.rootEl.removeClass('is-detail-open');
		this.detailEl.empty();
		emptyState(this.detailEl, this.hint);
	}
}

/**
 * Settings under a common heading, with the markup of Obsidian's own settings. (Its
 * `SettingGroup` needs 1.11.) Returns the element for the settings.
 */
export function settingGroup(parent: HTMLElement, heading?: string, desc?: string): HTMLElement {
	const el = parent.createDiv({ cls: 'setting-group' });
	if (heading) new Setting(el).setName(heading).setDesc(desc ?? '').setHeading();
	return el.createDiv({ cls: 'setting-items' });
}

export function emptyState(parent: HTMLElement, text: string, cls = ''): HTMLElement {
	const el = parent.createDiv({ cls: `publisher-empty ${cls}` });
	el.createDiv({ text });
	return el;
}

/** Row of a list: title, optional muted second line. Opens with click or Enter. */
export function listRow(parent: HTMLElement, title: string, subtitle: string, onOpen: (row: HTMLElement) => void): HTMLElement {
	const row = parent.createDiv({ cls: 'publisher-row', attr: { role: 'button', tabindex: '0' } });
	const text = row.createDiv({ cls: 'publisher-row-text' });
	text.createDiv({ cls: 'publisher-row-title', text: title });
	if (subtitle) text.createDiv({ cls: 'publisher-row-subtitle', text: subtitle });
	row.onclick = () => onOpen(row);
	onEnter(row, () => onOpen(row));
	return row;
}

/** Changes the second line of a row created with a subtitle. */
export function setSubtitle(row: HTMLElement, text: string) {
	row.querySelector('.publisher-row-subtitle')?.setText(text);
}

export function onEnter(el: HTMLElement, action: () => void) {
	el.addEventListener('keydown', e => {
		if (e.target !== el || (e.key !== 'Enter' && e.key !== ' ')) return;
		e.preventDefault();
		action();
	});
}

/** Splits a vault path into file name and folder for display. */
export function splitPath(path: string): { name: string; folder: string } {
	const slash = path.lastIndexOf('/');
	return { name: path.slice(slash + 1), folder: path.slice(0, Math.max(slash, 0)) };
}

/** Disables the button while `action` runs and shows errors as a notice. */
export async function busy(btn: ButtonComponent, action: () => Promise<unknown>) {
	btn.setDisabled(true);
	try {
		await action();
	} catch (e) {
		new Notice('Fehler: ' + (e as Error).message);
	} finally {
		btn.setDisabled(false);
	}
}

export function formatDateTime(date: string | number): string {
	return new Date(date).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Asks before an action that cannot be undone. */
export function confirmAction(app: App, title: string, text: string, confirmText: string): Promise<boolean> {
	return new Promise(resolve => {
		const modal = new Modal(app);
		let confirmed = false;
		modal.titleEl.setText(title);
		modal.contentEl.createEl('p', { text });
		const buttons = modal.modalEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText(confirmText).setWarning().onClick(() => {
			confirmed = true;
			modal.close();
		});
		new ButtonComponent(buttons).setButtonText('Abbrechen').onClick(() => modal.close());
		modal.onClose = () => resolve(confirmed);
		modal.open();
	});
}
