import { ButtonComponent, DropdownComponent, Notice, setIcon } from 'obsidian';
import type { ActionType, SyncAction, SyncDiff } from '../../sync-engine';
import { isTextFile } from '../../utils/diff';
import { formatSize } from '../../utils/format';
import { Merge } from '../../utils/merge';
import { MergeView } from '../merge-view';
import { renderChange } from '../note-preview';
import { SyncProgressBar } from '../progress';
import { Section, SplitPane, emptyState, listRow, onEnter, splitPath } from '../section';

interface GroupDef {
	key: keyof SyncDiff;
	title: string;
	icon: string;
	/** Possible actions, the first one is the default */
	actions: ActionType[];
}

const GROUPS: GroupDef[] = [
	{ key: 'conflicts', title: 'Konflikte', icon: 'alert-triangle', actions: ['push', 'pull'] },
	{ key: 'push', title: 'Hochladen', icon: 'arrow-up', actions: ['push'] },
	{ key: 'pull', title: 'Herunterladen', icon: 'arrow-down', actions: ['pull'] },
	{ key: 'serverOnly', title: 'Nur auf dem Server', icon: 'cloud', actions: ['pull', 'deleteRemote'] },
	{ key: 'deleteRemote', title: 'Vom Server löschen', icon: 'trash-2', actions: ['deleteRemote'] },
	{ key: 'deleteLocal', title: 'Auf dem Server gelöscht', icon: 'trash-2', actions: ['deleteLocal', 'push'] },
];

const ACTION_LABEL: Record<ActionType, string> = {
	push: 'Hochladen',
	pull: 'Herunterladen',
	deleteRemote: 'Vom Server löschen',
	deleteLocal: 'Lokal löschen',
};

const CONFLICT_LABEL: Partial<Record<ActionType, string>> = {
	push: 'Lokale Version',
	pull: 'Server-Version',
};

/** Pending changes: choose what is synced and how, with a preview of every file. */
export class ChangesSection extends Section {
	private diff: SyncDiff | null = null;
	/** Actions that differ from the group's default */
	private chosen = new Map<string, ActionType>();
	private unselected = new Set<string>();
	private collapsed = new Set<string>();
	private previews = 0;
	/** Unfinished merges by path, so that looking at another file loses nothing */
	private merges = new Map<string, Merge>();

	private progress = new SyncProgressBar(this.el, this.plugin);
	private countEl = this.actionsEl.createSpan({ cls: 'publisher-hint' });
	private refreshBtn = this.addIconAction('refresh-cw', 'Änderungen neu berechnen', () => this.refresh());
	private syncBtn = this.addAction('Synchronisieren', () => this.sync()).setCta();
	/** Updates all checkboxes to the current selection */
	private updateChecks: (() => void)[] = [];

	refresh() {
		// The bar is created after the body; it belongs above it.
		this.el.insertBefore(this.el.querySelector('.publisher-progress')!, this.bodyEl);
		if (!this.plugin.isConfigured) {
			this.diff = null;
			this.bodyEl.empty();
			const state = emptyState(this.bodyEl, 'Richte zuerst die Verbindung zum Server ein.');
			new ButtonComponent(state).setButtonText('Verbindung einrichten').onClick(() => this.view.navigate('settings'));
			this.updateSelection();
			return;
		}
		if (this.plugin.progress) {
			this.onProgress();
			return;
		}
		this.diff = null;
		this.updateSelection();
		return this.load(
			this.bodyEl,
			() => this.plugin.syncEngine.computeDiff(this.plugin.settings.syncObsidianSettings),
			diff => this.render(diff),
		);
	}

	onProgress() {
		this.progress.update();
		const running = !!this.plugin.progress;
		this.bodyEl.toggleClass('is-busy', running);
		this.refreshBtn.setDisabled(running);
		this.updateSelection();
	}

	onSyncDone() { return this.refresh(); }

	private get paths(): string[] {
		const { diff } = this;
		return diff ? GROUPS.flatMap(g => diff[g.key]) : [];
	}

	private render(diff: SyncDiff) {
		for (const { key } of GROUPS) diff[key].sort((x, y) => x.localeCompare(y));
		this.diff = diff;
		this.updateChecks = [];
		const paths = this.paths;
		this.view.setBadge('changes', paths.length);
		if (paths.length === 0) {
			emptyState(this.bodyEl, 'Alles ist synchronisiert.');
			this.updateSelection();
			return;
		}
		const pane = new SplitPane(this.bodyEl, 'Wähle eine Datei, um die Änderung anzusehen.');
		for (const group of GROUPS) {
			if (diff[group.key].length > 0) this.renderGroup(pane, group, diff[group.key]);
		}
		this.updateSelection();
	}

	private renderGroup(pane: SplitPane, group: GroupDef, paths: string[]) {
		const el = pane.listEl.createDiv({ cls: `publisher-group mod-${group.key}` });
		const isCollapsed = this.collapsed.has(group.key);
		el.toggleClass('is-collapsed', isCollapsed);

		const header = el.createDiv({ cls: 'publisher-group-header', attr: { role: 'button', tabindex: '0', 'aria-expanded': String(!isCollapsed) } });
		setIcon(header.createSpan({ cls: 'publisher-group-chevron' }), 'chevron-down');
		this.checkbox(header, paths, `Alle in „${group.title}“ auswählen`);
		setIcon(header.createSpan({ cls: 'publisher-group-icon' }), group.icon);
		header.createSpan({ cls: 'publisher-group-title', text: group.title });
		header.createSpan({ cls: 'publisher-count', text: String(paths.length) });
		const toggle = () => {
			const collapse = !this.collapsed.has(group.key);
			if (collapse) this.collapsed.add(group.key);
			else this.collapsed.delete(group.key);
			el.toggleClass('is-collapsed', collapse);
			header.setAttr('aria-expanded', String(!collapse));
		};
		header.onclick = toggle;
		onEnter(header, toggle);

		const rows = el.createDiv({ cls: 'publisher-group-rows' });
		for (const path of paths) {
			const { name, folder } = splitPath(path);
			const row = listRow(rows, name, folder, r => this.preview(pane, r, group, path));
			row.setAttr('title', path);
			const cb = this.checkbox(row, [path], `${name} auswählen`);
			row.prepend(cb);
			if (group.actions.length > 1) {
				const dropdown = new DropdownComponent(row);
				for (const action of group.actions) dropdown.addOption(action, this.label(group, action));
				dropdown.setValue(this.actionFor(group, path)).onChange(value => {
					this.chosen.set(path, value as ActionType);
					this.preview(pane, row, group, path);
				});
				dropdown.selectEl.setAttr('aria-label', `Aktion für ${name}`);
				dropdown.selectEl.onclick = e => e.stopPropagation();
			}
		}
	}

	private label(group: GroupDef, action: ActionType): string {
		return (group.key === 'conflicts' && CONFLICT_LABEL[action]) || ACTION_LABEL[action];
	}

	private actionFor(group: GroupDef, path: string): ActionType {
		const chosen = this.chosen.get(path);
		return chosen && group.actions.includes(chosen) ? chosen : group.actions[0];
	}

	// ── Selection ─────────────────────────────────────────────────────────────

	private checkbox(parent: HTMLElement, paths: string[], label: string): HTMLInputElement {
		const cb = parent.createEl('input', { type: 'checkbox', attr: { 'aria-label': label } });
		cb.onclick = e => e.stopPropagation();
		cb.onchange = () => {
			for (const path of paths) {
				if (cb.checked) this.unselected.delete(path);
				else this.unselected.add(path);
			}
			this.updateSelection();
		};
		this.updateChecks.push(() => {
			const off = paths.filter(p => this.unselected.has(p)).length;
			cb.checked = off === 0;
			cb.indeterminate = off > 0 && off < paths.length;
		});
		return cb;
	}

	private updateSelection() {
		const paths = this.paths;
		const selected = paths.filter(p => !this.unselected.has(p)).length;
		if (this.diff) for (const update of this.updateChecks) update();
		this.countEl.setText(paths.length > 0 ? `${selected} von ${paths.length} ausgewählt` : '');
		this.syncBtn.setDisabled(selected === 0 || !!this.plugin.progress);
	}

	private async sync() {
		const { diff } = this;
		if (!diff) return;
		const actions: SyncAction[] = GROUPS.flatMap(group => diff[group.key]
			.filter(path => !this.unselected.has(path))
			.map((path): SyncAction => ({ type: this.actionFor(group, path), path })));
		this.chosen.clear();
		try {
			const items = await this.plugin.runSync('manual', onProgress =>
				this.plugin.syncEngine.executeActions(actions, onProgress));
			this.plugin.noticeResult(items);
		} catch (e) {
			new Notice('Synchronisierung fehlgeschlagen: ' + (e as Error).message);
		}
	}

	// ── Preview ───────────────────────────────────────────────────────────────

	private async readBoth(path: string): Promise<{ local: ArrayBuffer | null; server: ArrayBuffer | null }> {
		const [local, server] = await Promise.all([
			this.plugin.syncEngine.readLocalFile(path).catch(() => null),
			this.api.downloadFile(path).catch(() => null),
		]);
		return { local, server };
	}

	private async preview(pane: SplitPane, row: HTMLElement, group: GroupDef, path: string) {
		const preview = ++this.previews;
		const el = pane.open(row, path);
		emptyState(el, 'Lädt …');
		const action = this.actionFor(group, path);
		const { local, server } = await this.readBoth(path);
		if (preview !== this.previews) return;
		el.empty();

		const bar = el.createDiv({ cls: 'publisher-detail-bar' });
		bar.createSpan({ cls: 'publisher-hint', text: this.describe(group, action) });
		if (!isTextFile(path)) {
			const size = (data: ArrayBuffer | null) => data ? formatSize(data.byteLength) : 'nicht vorhanden';
			el.createDiv({ cls: 'publisher-hint', text: `Keine Textdatei. Lokal: ${size(local)}, Server: ${size(server)}.` });
			return;
		}
		const decode = (data: ArrayBuffer | null) => data && new TextDecoder().decode(data);
		const localText = decode(local), serverText = decode(server);
		if (group.key === 'conflicts' && localText !== null && serverText !== null) {
			new ButtonComponent(bar).setButtonText('Zusammenführen')
				.onClick(() => this.merge(pane, row, group, path, localText, serverText));
		}
		const context = this.previewContext(path);
		switch (action) {
			case 'push': renderChange(bar, el, context, serverText, localText, 'new'); break;
			case 'pull': renderChange(bar, el, context, localText, serverText, 'old'); break;
			case 'deleteRemote': renderChange(bar, el, context, serverText, null, null); break;
			case 'deleteLocal': renderChange(bar, el, context, localText, null, 'old'); break;
		}
	}

	private describe(group: GroupDef, action: ActionType): string {
		const what: Record<ActionType, string> = {
			push: 'So ändert sich die Datei auf dem Server.',
			pull: 'So ändert sich die lokale Datei.',
			deleteRemote: 'Die Datei wird auf dem Server gelöscht.',
			deleteLocal: 'Die Datei wird lokal gelöscht.',
		};
		return group.key === 'conflicts' ? `Auf beiden Seiten geändert. ${what[action]}` : what[action];
	}

	private merge(pane: SplitPane, row: HTMLElement, group: GroupDef, path: string, local: string, server: string) {
		this.previews++;
		const el = pane.open(row, path);
		let merge = this.merges.get(path);
		if (!merge || merge.local !== local || merge.server !== server) {
			merge = new Merge(local, server);
			this.merges.set(path, merge);
		}
		new MergeView(el, this.previewContext(path), merge, {
			cancel: () => {
				this.merges.delete(path);
				return this.preview(pane, row, group, path);
			},
			apply: async text => {
				const current = await this.readBoth(path);
				const same = (data: ArrayBuffer | null, was: string) => data !== null && new TextDecoder().decode(data) === was;
				if (!same(current.local, local) || !same(current.server, server)) {
					throw new Error('Die Datei hat sich inzwischen geändert oder der Server ist nicht erreichbar. Es wurde nichts überschrieben.');
				}
				await this.plugin.syncEngine.writeLocalFile(path, new TextEncoder().encode(text).buffer as ArrayBuffer);
				this.merges.delete(path);
				// The local file now holds the result, so it is what gets uploaded.
				this.chosen.set(path, 'push');
				this.unselected.delete(path);
				row.querySelector('select')!.value = 'push';
				this.updateSelection();
				new Notice('Zusammengeführt. Mit „Synchronisieren“ kommt das Ergebnis auf den Server.');
				await this.preview(pane, row, group, path);
			},
		});
	}
}
