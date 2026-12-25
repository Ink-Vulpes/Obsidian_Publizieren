import { Notice, Setting } from 'obsidian';
import type { ButtonComponent } from 'obsidian';
import type { ProgressFn } from '../../sync-engine';
import type { SyncLogItem, SyncTrigger } from '../../api';
import { SyncProgressBar } from '../progress';
import { Section, busy, confirmAction, settingGroup } from '../section';

/** Settings of this device and the actions that replace everything on one side. */
export class SettingsSection extends Section {
	private progress: SyncProgressBar | null = null;
	private syncButtons: ButtonComponent[] = [];

	refresh() {
		const { plugin, bodyEl } = this;
		const { settings } = plugin;
		const scrollTop = bodyEl.scrollTop;
		bodyEl.empty();

		// ── Connection ────────────────────────────────────────────────────────
		const connection = settingGroup(bodyEl, 'Verbindung');
		new Setting(connection)
			.setName('Server-Adresse')
			.setDesc('Zum Beispiel https://notes.example.com')
			.addText(text => text.setPlaceholder('https://…').setValue(settings.serverUrl).onChange(value => {
				settings.serverUrl = value.trim();
				plugin.saveSettings();
			}));
		new Setting(connection).setName('Benutzername').addText(text => text.setValue(settings.username).onChange(value => {
			settings.username = value.trim();
			plugin.saveSettings();
		}));
		new Setting(connection).setName('Passwort').addText(text => {
			text.inputEl.type = 'password';
			text.setValue(settings.password).onChange(value => {
				settings.password = value;
				plugin.saveSettings();
			});
		});
		const test = new Setting(connection)
			.setName('Verbindung testen')
			.setDesc('Prüft Adresse und Zugangsdaten.')
			.addButton(btn => btn.setButtonText('Testen').onClick(async () => {
				btn.setDisabled(true);
				test.setDesc('Verbindet …');
				await this.view.reconnect();
				const { me, connectionError } = this.view;
				test.descEl.toggleClass('publisher-error', !me);
				test.setDesc(me ? `Verbunden als ${me.username}.` : connectionError ?? 'Adresse oder Benutzername fehlt.');
				btn.setDisabled(false);
			}));

		// ── Sync ──────────────────────────────────────────────────────────────
		const sync = settingGroup(bodyEl, 'Synchronisierung');
		new Setting(sync)
			.setName('Gerätename')
			.setDesc('Erscheint im Sync-Protokoll.')
			.addText(text => text.setPlaceholder(plugin.deviceName).setValue(settings.deviceName).onChange(value => {
				settings.deviceName = value.trim();
				plugin.saveSettings();
			}));
		new Setting(sync)
			.setName('Automatisch synchronisieren')
			.setDesc('Im Hintergrund und ohne Rückfrage. Bei Konflikten gilt die lokale Version.')
			.addToggle(toggle => toggle.setValue(settings.autoSync).onChange(value => {
				settings.autoSync = value;
				plugin.saveSettings();
				if (value) plugin.startAutoSync();
				else plugin.stopAutoSync();
				this.refresh();
			}));
		if (settings.autoSync) {
			const interval = new Setting(sync)
				.setName('Abstand')
				.setDesc(`Alle ${settings.autoSyncIntervalMinutes} Minuten`)
				.addSlider(slider => slider.setLimits(5, 120, 5).setValue(settings.autoSyncIntervalMinutes).onChange(value => {
					settings.autoSyncIntervalMinutes = value;
					interval.setDesc(`Alle ${value} Minuten`);
					plugin.saveSettings();
					plugin.startAutoSync();
				}));
		}
		new Setting(sync)
			.setName('Beim Start synchronisieren')
			.setDesc('Einmal, direkt nachdem Obsidian geöffnet wurde.')
			.addToggle(toggle => toggle.setValue(settings.syncOnStartup).onChange(value => {
				settings.syncOnStartup = value;
				plugin.saveSettings();
			}));
		new Setting(sync)
			.setName('Obsidian-Einstellungen einbeziehen')
			.setDesc('Synchronisiert auch Plugins, Themes, Snippets und Tastenkürzel. Fensteraufteilung und Zugangsdaten bleiben auf diesem Gerät.')
			.addToggle(toggle => toggle.setValue(settings.syncObsidianSettings).onChange(value => {
				settings.syncObsidianSettings = value;
				plugin.saveSettings();
			}));

		// ── Replace one side ──────────────────────────────────────────────────
		const replace = settingGroup(bodyEl, 'Alles ersetzen');
		this.syncButtons = [];
		new Setting(replace)
			.setName('Vault vom Server befüllen')
			.setDesc('Lädt alle Dateien vom Server. Gleichnamige lokale Dateien werden überschrieben.')
			.addButton(btn => {
				this.syncButtons.push(btn);
				btn.setButtonText('Befüllen').setWarning().onClick(() => this.replaceAll(
					btn, 'init',
					'Vault vom Server befüllen?',
					'Alle Dateien vom Server werden in diese Vault geladen. Gleichnamige lokale Dateien werden überschrieben.',
					onProgress => plugin.syncEngine.pullAllFromServer(onProgress, settings.syncObsidianSettings),
				));
			});
		new Setting(replace)
			.setName('Server zurücksetzen')
			.setDesc('Löscht alle Dateien auf dem Server und lädt diese Vault neu hoch. Nur für Admins.')
			.addButton(btn => {
				this.syncButtons.push(btn);
				btn.setButtonText('Zurücksetzen').setWarning().onClick(() => this.replaceAll(
					btn, 'reset',
					'Server zurücksetzen?',
					'Alle Dateien auf dem Server werden endgültig gelöscht. Danach wird diese Vault vollständig hochgeladen.',
					onProgress => plugin.syncEngine.resetServer(onProgress, settings.syncObsidianSettings),
				));
			});
		this.progress = new SyncProgressBar(bodyEl, plugin);
		this.onProgress();
		bodyEl.scrollTop = scrollTop;
	}

	onProgress() {
		this.progress?.update();
		for (const btn of this.syncButtons) btn.setDisabled(!!this.plugin.progress);
	}

	private async replaceAll(
		btn: ButtonComponent,
		trigger: SyncTrigger,
		title: string,
		text: string,
		work: (onProgress: ProgressFn) => Promise<SyncLogItem[]>,
	) {
		if (!this.plugin.isConfigured) {
			new Notice('Trage zuerst Server-Adresse und Zugangsdaten ein.');
			return;
		}
		if (!await confirmAction(this.app, title, text, btn.buttonEl.getText())) return;
		await busy(btn, async () => this.plugin.noticeResult(await this.plugin.runSync(trigger, work)));
	}
}
