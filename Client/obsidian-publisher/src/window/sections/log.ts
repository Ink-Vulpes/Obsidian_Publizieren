import { ButtonComponent, setIcon } from 'obsidian';
import type { SyncLogItem, SyncRun, SyncTrigger } from '../../api';
import { Section, busy, confirmAction, emptyState, onEnter } from '../section';
import { formatSize } from '../../utils/format';

const PAGE_SIZE = 50;

export const TRIGGER_LABEL: Record<SyncTrigger, string> = {
	manual: 'manuell',
	auto: 'automatisch',
	startup: 'beim Start',
	reset: 'Server zurückgesetzt',
	init: 'Vault befüllt',
};

const ITEM_GROUPS: { action: SyncLogItem['action']; title: string }[] = [
	{ action: 'upload', title: 'Hochgeladen' },
	{ action: 'download', title: 'Heruntergeladen' },
	{ action: 'delete_remote', title: 'Vom Server gelöscht' },
	{ action: 'delete_local', title: 'Lokal gelöscht' },
];

export function runSummary(run: SyncRun): string {
	const parts = [
		run.uploaded && `${run.uploaded} hochgeladen`,
		run.downloaded && `${run.downloaded} heruntergeladen`,
		run.deleted_remote && `${run.deleted_remote} vom Server gelöscht`,
		run.deleted_local && `${run.deleted_local} lokal gelöscht`,
		run.errors && `${run.errors} fehlgeschlagen`,
	];
	return parts.filter(Boolean).join(', ');
}

/** The sync log stored in the server's database. */
export class LogSection extends Section {
	private clearBtn = this.addAction('Protokoll leeren', () => this.clear());
	private refreshBtn = this.addIconAction('refresh-cw', 'Neu laden', () => this.refresh());

	refresh() {
		this.clearBtn.buttonEl.toggle(!!this.view.me?.is_admin);
		if (!this.plugin.isConfigured) {
			this.bodyEl.empty();
			emptyState(this.bodyEl, 'Richte zuerst die Verbindung zum Server ein.');
			return;
		}
		return this.load(
			this.bodyEl,
			async () => {
				await this.plugin.syncLog.flush();
				return this.api.getSyncLog(PAGE_SIZE);
			},
			({ total, runs }) => this.render(total, runs),
		);
	}

	onSyncDone() { return this.refresh(); }

	private render(total: number, runs: SyncRun[]) {
		const pending = this.plugin.syncLog.pending.length;
		if (pending > 0) {
			this.bodyEl.createDiv({
				cls: 'publisher-hint publisher-log-pending',
				text: `${pending} ${pending === 1 ? 'Eintrag wartet' : 'Einträge warten'} noch auf die Übertragung zum Server.`,
			});
		}
		if (total === 0) {
			emptyState(this.bodyEl, 'Noch keine Synchronisierung aufgezeichnet.');
			return;
		}
		const list = this.bodyEl.createDiv({ cls: 'publisher-log' });
		let day = '';
		let shown = 0;
		const add = (page: SyncRun[]) => {
			for (const run of page) {
				const runDay = new Date(run.started_at).toLocaleDateString('de-DE', { dateStyle: 'full' });
				if (runDay !== day) {
					day = runDay;
					list.createDiv({ cls: 'publisher-log-day', text: day });
				}
				this.renderRun(list, run);
			}
			shown += page.length;
		};
		add(runs);

		if (shown >= total) return;
		const footer = this.bodyEl.createDiv({ cls: 'publisher-log-more' });
		const more = new ButtonComponent(footer).setButtonText('Ältere Einträge laden');
		more.onClick(() => busy(more, async () => {
			const page = await this.api.getSyncLog(PAGE_SIZE, shown);
			add(page.runs);
			if (shown >= page.total || page.runs.length === 0) footer.remove();
		}));
	}

	private renderRun(parent: HTMLElement, run: SyncRun) {
		const el = parent.createDiv({ cls: 'publisher-log-run is-collapsed' });
		const header = el.createDiv({ cls: 'publisher-row', attr: { role: 'button', tabindex: '0', 'aria-expanded': 'false' } });
		setIcon(header.createSpan({ cls: 'publisher-group-chevron' }), 'chevron-down');
		header.createSpan({
			cls: 'publisher-log-time',
			text: new Date(run.started_at).toLocaleTimeString('de-DE', { timeStyle: 'short' }),
		});
		const text = header.createDiv({ cls: 'publisher-row-text' });
		text.createDiv({ cls: 'publisher-row-title', text: runSummary(run) });
		text.createDiv({
			cls: 'publisher-row-subtitle',
			text: [run.device_name, run.username, TRIGGER_LABEL[run.trigger] ?? run.trigger].filter(Boolean).join(' · '),
		});
		if (run.errors > 0) {
			const icon = header.createSpan({ cls: 'publisher-error', attr: { 'aria-label': 'Mit Fehlern' } });
			setIcon(icon, 'alert-circle');
		}

		const detail = el.createDiv({ cls: 'publisher-log-detail' });
		let loaded = false;
		const toggle = async () => {
			const collapse = !el.hasClass('is-collapsed');
			el.toggleClass('is-collapsed', collapse);
			header.setAttr('aria-expanded', String(!collapse));
			if (collapse || loaded) return;
			loaded = true;
			detail.setText('Lädt …');
			try {
				const items = await this.api.getSyncLogItems(run.id);
				detail.empty();
				this.renderItems(detail, items);
			} catch (e) {
				loaded = false;
				detail.setText('Fehler: ' + (e as Error).message);
			}
		};
		header.onclick = toggle;
		onEnter(header, toggle);
	}

	private renderItems(parent: HTMLElement, items: SyncLogItem[]) {
		const group = (title: string, entries: SyncLogItem[], cls = '') => {
			if (entries.length === 0) return;
			parent.createDiv({ cls: `publisher-log-group ${cls}`, text: `${title} (${entries.length})` });
			for (const item of entries) {
				const row = parent.createDiv({ cls: 'publisher-log-item' });
				row.createSpan({ cls: 'publisher-log-path', text: item.path });
				const note = item.error ?? (item.size != null ? formatSize(item.size) : '');
				row.createSpan({ cls: item.error ? 'publisher-error' : 'publisher-hint', text: note });
			}
		};
		group('Fehlgeschlagen', items.filter(i => i.error), 'publisher-error');
		for (const { action, title } of ITEM_GROUPS) {
			group(title, items.filter(i => !i.error && i.action === action));
		}
	}

	private async clear() {
		const ok = await confirmAction(
			this.app,
			'Sync-Protokoll leeren?',
			'Alle Einträge aller Benutzer und Geräte werden aus der Datenbank gelöscht. Das lässt sich nicht rückgängig machen.',
			'Protokoll leeren',
		);
		if (!ok) return;
		await busy(this.clearBtn, () => this.api.clearSyncLog());
		await this.refresh();
	}
}
