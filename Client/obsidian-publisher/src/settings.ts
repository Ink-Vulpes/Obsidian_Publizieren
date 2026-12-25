import { App, PluginSettingTab, Setting } from 'obsidian';
import type ObsidianPublisher from './main';

export interface PublisherSettings {
	serverUrl: string;
	username: string;
	password: string;
	autoSync: boolean;
	autoSyncIntervalMinutes: number;
	deviceName: string;
	syncOnStartup: boolean;
	syncObsidianSettings: boolean;
}

export const DEFAULT_SETTINGS: PublisherSettings = {
	serverUrl: 'https://localhost:3000',
	username: '',
	password: '',
	autoSync: false,
	autoSyncIntervalMinutes: 30,
	deviceName: '',
	syncOnStartup: false,
	syncObsidianSettings: false,
};

/** All settings live in the plugin window; this tab only leads there. */
export class PublisherSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ObsidianPublisher) {
		super(app, plugin);
	}

	display(): void {
		this.containerEl.empty();
		new Setting(this.containerEl)
			.setName('Einstellungen im Publizieren-Fenster')
			.setDesc('Verbindung, Synchronisierung und Verwaltung des Servers liegen gemeinsam in einem eigenen Fenster.')
			.addButton(btn => btn
				.setButtonText('Fenster öffnen')
				.setCta()
				.onClick(() => this.plugin.openWindow('settings')));
	}
}
