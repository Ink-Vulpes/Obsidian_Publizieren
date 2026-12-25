import { ButtonComponent, Setting } from 'obsidian';
import { Section, emptyState, formatDateTime, settingGroup } from '../section';
import { SyncProgressBar } from '../progress';
import { getFrontmatterBool } from '../../utils/frontmatter';
import { TRIGGER_LABEL, runSummary } from './log';

/** Start page: connection, sync, the current note and the last sync run. */
export class OverviewSection extends Section {
	private progress: SyncProgressBar | null = null;
	private syncBtn: ButtonComponent | null = null;
	private renders = 0;

	refresh() {
		const render = ++this.renders;
		const { plugin, view } = this;
		this.bodyEl.empty();
		this.progress = null;
		this.syncBtn = null;

		if (!plugin.isConfigured) {
			const state = emptyState(this.bodyEl, 'Noch kein Server eingerichtet. Trage Adresse und Zugangsdaten ein, um deine Vault zu veröffentlichen.');
			new ButtonComponent(state).setButtonText('Verbindung einrichten').setCta().onClick(() => view.navigate('settings'));
			return;
		}

		// ── Connection ────────────────────────────────────────────────────────
		const items = settingGroup(this.bodyEl);
		const connection = new Setting(items).setName('Verbindung');
		if (view.me) {
			connection.setDesc(`Angemeldet als ${view.me.username} bei ${plugin.settings.serverUrl}`);
			connection.addButton(btn => btn.setButtonText('Webseite öffnen').onClick(() => plugin.openSite()));
		} else if (view.connectionError) {
			connection.setDesc(`Keine Verbindung zu ${plugin.settings.serverUrl}: ${view.connectionError}`);
			connection.descEl.addClass('publisher-error');
			connection
				.addButton(btn => btn.setButtonText('Einstellungen').onClick(() => view.navigate('settings')))
				.addButton(btn => btn.setButtonText('Erneut versuchen').onClick(() => view.reconnect()));
		} else {
			connection.setDesc('Verbindet …');
		}

		// ── Sync ──────────────────────────────────────────────────────────────
		new Setting(items)
			.setName('Synchronisierung')
			.setDesc('Sofort synchronisieren übernimmt bei Konflikten die lokale Version und lädt Dateien, die nur auf dem Server liegen, herunter.')
			.addButton(btn => btn.setButtonText('Änderungen prüfen').onClick(() => view.navigate('changes')))
			.addButton(btn => {
				this.syncBtn = btn;
				btn.setButtonText('Sofort synchronisieren').setCta().onClick(() => plugin.syncSilent('manual'));
			});
		const lastRun = new Setting(items).setName('Letzte Synchronisierung').setDesc('Lädt …')
			.addButton(btn => btn.setButtonText('Protokoll öffnen').onClick(() => view.navigate('log')));
		this.loadLastRun(lastRun, render);
		this.progress = new SyncProgressBar(this.bodyEl, plugin);

		// ── Current note ──────────────────────────────────────────────────────
		const file = this.app.workspace.getActiveFile();
		if (file?.extension === 'md') {
			const note = new Setting(settingGroup(this.bodyEl, 'Aktuelle Notiz')).setName(file.basename);
			(async () => {
				const field = await plugin.publishField();
				const published = getFrontmatterBool(await this.app.vault.cachedRead(file), field);
				if (render !== this.renders) return;
				note.setDesc(`Auf der Webseite veröffentlichen (Feld „${field}“). Gilt ab der nächsten Synchronisierung.`);
				note.addToggle(toggle => toggle.setValue(published).onChange(() => plugin.togglePublishField(file)));
			})();
		}
		this.onProgress();
	}

	onProgress() {
		this.progress?.update();
		this.syncBtn?.setDisabled(!!this.plugin.progress);
	}

	onSyncDone() { this.refresh(); }

	private async loadLastRun(setting: Setting, render: number) {
		let text: string;
		try {
			const run = (await this.api.getSyncLog(1)).runs[0];
			text = run
				? `${formatDateTime(run.started_at)}, ${run.device_name}, ${TRIGGER_LABEL[run.trigger]}: ${runSummary(run)}`
				: 'Noch keine Synchronisierung aufgezeichnet.';
		} catch {
			text = 'Nicht abrufbar.';
		}
		if (render === this.renders) setting.setDesc(text);
	}
}
