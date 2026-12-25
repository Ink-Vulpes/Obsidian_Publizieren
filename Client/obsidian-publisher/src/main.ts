import { Events, ItemView, Notice, Platform, Plugin, debounce } from 'obsidian';
import type { TFile } from 'obsidian';
import { ApiClient } from './api';
import type { SyncLogItem, SyncRunReport, SyncTrigger } from './api';
import { SyncEngine } from './sync-engine';
import type { ProgressFn, SyncState } from './sync-engine';
import { SyncLog, countErrors, fromLegacy } from './sync-log';
import type { LegacyLogEntry } from './sync-log';
import { DEFAULT_SETTINGS, PublisherSettingTab } from './settings';
import type { PublisherSettings } from './settings';
import { formatDuration, formatSize } from './utils/format';
import type { UploadProgress } from './utils/upload-meter';
import { getFrontmatterBool, toggleFrontmatterBool } from './utils/frontmatter';
import { PublisherView, PUBLISHER_VIEW_TYPE } from './window/PublisherView';
import type { SectionId } from './window/PublisherView';

interface PluginData {
	settings: PublisherSettings;
	syncState: SyncState;
	deviceId: string;
	/** Sync runs the server has not received yet */
	pendingLog: SyncRunReport[];
	/** Local log of plugin versions up to 1.0.18, moved into pendingLog on load */
	logEntries?: LegacyLogEntry[];
}

export interface SyncProgress {
	message: string;
	done: number;
	total: number;
	upload?: UploadProgress;
}

/** Side panels of plugin versions up to 1.0.18, which may still be part of the saved layout. */
const LEGACY_VIEW_TYPES = ['obsidian-publisher-changes', 'obsidian-publisher-log'];

export default class ObsidianPublisher extends Plugin {
	settings: PublisherSettings;
	api: ApiClient;
	syncEngine: SyncEngine;
	syncLog: SyncLog;
	/** `progress` while a sync runs, `sync-done` after it, `settings` when the settings changed */
	events = new Events();
	/** The running sync, or `null` */
	progress: SyncProgress | null = null;

	private toolbarButtons = new Map<ItemView, HTMLElement>();
	private autoSyncTimer: number | null = null;
	private statusBar: HTMLElement;
	private deviceId: string;
	private syncState: SyncState = {};
	private notifySettings = debounce(() => this.events.trigger('settings'), 600, true);

	async onload() {
		const pendingLog = await this.loadPluginData();

		this.api = new ApiClient(this.settings);
		this.syncEngine = new SyncEngine(this.app, this.api);
		this.syncEngine.loadSyncState(this.syncState);
		this.syncLog = new SyncLog(this.api, pendingLog, () => this.savePluginData());

		this.registerView(PUBLISHER_VIEW_TYPE, leaf => new PublisherView(leaf, this));
		this.app.workspace.onLayoutReady(() => {
			for (const type of LEGACY_VIEW_TYPES) this.app.workspace.detachLeavesOfType(type);
			this.addToolbarButtons();
			this.registerEvent(this.app.workspace.on('layout-change', () => this.addToolbarButtons()));
			this.registerEvent(this.app.workspace.on('active-leaf-change', () => this.addToolbarButtons()));
		});

		this.statusBar = this.addStatusBarItem();
		this.statusBar.addClass('mod-clickable');
		this.statusBar.setAttr('aria-label', 'Publizieren öffnen');
		this.statusBar.setAttr('data-tooltip-position', 'top');
		this.statusBar.onclick = () => this.openWindow();
		this.setStatus('bereit');

		this.addRibbonIcon('globe', 'Publizieren', () => this.openWindow());

		this.addCommand({ id: 'open-window', name: 'Fenster öffnen', icon: 'globe', callback: () => this.openWindow() });
		this.addCommand({ id: 'open-changes', name: 'Ausstehende Änderungen anzeigen', callback: () => this.openWindow('changes') });
		this.addCommand({ id: 'sync-silent', name: 'Jetzt synchronisieren', callback: () => this.syncSilent('manual') });
		this.addCommand({ id: 'toggle-publish', name: 'Veröffentlichung umschalten', callback: () => this.togglePublishField() });
		this.addCommand({ id: 'open-site', name: 'Webseite öffnen (eingeloggt)', callback: () => this.openSite() });

		this.addSettingTab(new PublisherSettingTab(this.app, this));

		if (this.settings.autoSync) this.startAutoSync();
		if (this.settings.syncOnStartup) window.setTimeout(() => this.syncSilent('startup'), 2000);
		window.setTimeout(() => this.connectDevice(), 5000);
	}

	onunload() {
		this.stopAutoSync();
		for (const button of this.toolbarButtons.values()) button.remove();
	}

	get isConfigured(): boolean {
		return !!this.settings.serverUrl && !!this.settings.username;
	}

	// ── Window ────────────────────────────────────────────────────────────────

	/** Adds the button to the toolbar at the top of every open tab that does not have it yet. */
	private addToolbarButtons() {
		const { workspace } = this.app;
		const open = new Set<ItemView>();
		workspace.iterateAllLeaves(leaf => {
			const { view } = leaf;
			const root = leaf.getRoot();
			if (!(view instanceof ItemView) || view instanceof PublisherView) return;
			if (root === workspace.leftSplit || root === workspace.rightSplit) return;
			open.add(view);
			if (!this.toolbarButtons.has(view)) {
				this.toolbarButtons.set(view, view.addAction('globe', 'Publizieren', () => this.openWindow()));
			}
		});
		for (const view of this.toolbarButtons.keys()) if (!open.has(view)) this.toolbarButtons.delete(view);
	}

	/** Opens the plugin window (a tab on mobile, which has no windows) or brings it to the front. */
	async openWindow(section?: SectionId) {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(PUBLISHER_VIEW_TYPE)[0];
		if (leaf) {
			await workspace.revealLeaf(leaf);
			leaf.view.containerEl.win.focus();
			if (section && leaf.view instanceof PublisherView) leaf.view.navigate(section);
			return;
		}
		leaf = Platform.isDesktopApp
			? workspace.openPopoutLeaf({ size: { width: 1080, height: 760 } })
			: workspace.getLeaf('tab');
		await leaf.setViewState({ type: PUBLISHER_VIEW_TYPE, active: true, state: section ? { section } : {} });
	}

	// ── Settings & data ───────────────────────────────────────────────────────

	/** Loads settings and sync state; returns the sync runs that still have to be reported. */
	private async loadPluginData(): Promise<SyncRunReport[]> {
		const raw: Partial<PluginData> = await this.loadData() ?? {};
		this.settings = Object.assign({}, DEFAULT_SETTINGS, raw.settings ?? {});
		this.syncState = raw.syncState ?? {};
		this.deviceId = raw.deviceId ?? uuid();
		return [
			...fromLegacy(raw.logEntries ?? [], this.deviceId, this.deviceName),
			...(raw.pendingLog ?? []),
		];
	}

	async saveSettings() {
		this.api.updateSettings(this.settings);
		await this.savePluginData();
		this.notifySettings();
	}

	async savePluginData() {
		const data: PluginData = {
			settings: this.settings,
			syncState: this.syncEngine.getSyncState(),
			deviceId: this.deviceId,
			pendingLog: this.syncLog.pending,
		};
		await this.saveData(data);
	}

	// ── Auto-sync ─────────────────────────────────────────────────────────────

	startAutoSync() {
		this.stopAutoSync();
		const ms = this.settings.autoSyncIntervalMinutes * 60 * 1000;
		this.autoSyncTimer = window.setInterval(() => this.syncSilent('auto'), ms);
	}

	stopAutoSync() {
		if (this.autoSyncTimer !== null) {
			window.clearInterval(this.autoSyncTimer);
			this.autoSyncTimer = null;
		}
	}

	// ── Sync ──────────────────────────────────────────────────────────────────

	/**
	 * Every sync goes through here: allows only one at a time, publishes the progress and
	 * records the run in the server's sync log. Runs that changed nothing are not recorded.
	 */
	async runSync(
		trigger: SyncTrigger,
		work: (onProgress: ProgressFn) => Promise<SyncLogItem[]>,
	): Promise<SyncLogItem[]> {
		if (this.progress) throw new Error('Es läuft bereits eine Synchronisierung.');
		const startedAt = Date.now();
		const update: ProgressFn = (message, done, total, upload) => {
			this.progress = { message, done, total, upload };
			const left = upload ? `, noch ${formatSize(upload.remaining)}${upload.seconds === null ? '' : `, ${formatDuration(upload.seconds)}`}` : '';
			this.setStatus(total > 0 ? `${Math.floor(done)}/${total}${left}` : 'synchronisiert …');
			this.events.trigger('progress');
		};
		update('Vergleiche Dateien …', 0, 0);
		try {
			const items = await work(update);
			if (items.length > 0) {
				await this.syncLog.record({
					run_id: uuid(),
					device_id: this.deviceId,
					device_name: this.deviceName,
					trigger,
					started_at: startedAt,
					finished_at: Date.now(),
					items,
				});
				try { await this.api.reloadVault(); } catch { /* the server reloads with the next sync */ }
			}
			const failed = countErrors(items);
			this.setStatus(failed > 0 ? `${failed} Fehler` : items.length > 0 ? 'synchronisiert' : 'bereit');
			return items;
		} catch (e) {
			this.setStatus('Fehler');
			throw e;
		} finally {
			this.progress = null;
			this.events.trigger('progress');
			this.events.trigger('sync-done');
		}
	}

	/** Syncs without questions. Only a sync started by the user reports success. */
	async syncSilent(trigger: SyncTrigger) {
		const manual = trigger === 'manual';
		if (!this.isConfigured) {
			if (manual) this.openWindow('settings');
			return;
		}
		if (this.progress) {
			if (manual) new Notice('Es läuft bereits eine Synchronisierung.');
			return;
		}
		try {
			const items = await this.runSync(trigger, onProgress =>
				this.syncEngine.syncAll(onProgress, this.settings.syncObsidianSettings));
			if (manual || countErrors(items) > 0) this.noticeResult(items);
		} catch (e) {
			new Notice('Synchronisierung fehlgeschlagen: ' + (e as Error).message);
		}
	}

	noticeResult(items: SyncLogItem[]) {
		const failed = countErrors(items);
		if (items.length === 0) new Notice('Alles ist bereits synchronisiert.');
		else if (failed > 0) new Notice(`Synchronisiert mit ${failed} Fehlern. Details stehen im Sync-Protokoll.`);
		else new Notice(`${items.length} ${items.length === 1 ? 'Datei' : 'Dateien'} synchronisiert.`);
	}

	// ── Device ────────────────────────────────────────────────────────────────

	get deviceName(): string {
		return this.settings.deviceName || `Obsidian (${navigator.platform})`;
	}

	private async connectDevice() {
		if (!this.isConfigured) return;
		try { await this.api.registerDevice(this.deviceId, this.deviceName); } catch { /* silent */ }
		await this.syncLog.flush();
	}

	private setStatus(msg: string) { this.statusBar.setText(`☁ ${msg}`); }

	// ── Open site ─────────────────────────────────────────────────────────────

	async openSite(next = '/') {
		if (!this.settings.serverUrl) {
			new Notice('Bitte zuerst die Server-URL in den Einstellungen konfigurieren.');
			return;
		}
		let url: string;
		try {
			const token = await this.api.ensureToken();
			const base = this.settings.serverUrl.replace(/\/$/, '');
			url = `${base}/auto-login?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`;
		} catch (e) {
			new Notice('Anmeldung fehlgeschlagen: ' + (e as Error).message);
			return;
		}

		// Try Surfing (internal browser plugin) first
		const surfing = (this.app as any).plugins?.plugins?.['surfing'];
		if (surfing) {
			const leaf = this.app.workspace.getLeaf('tab');
			await leaf.setViewState({ type: 'surfing-view', state: { url } });
			this.app.workspace.revealLeaf(leaf);
			return;
		}

		// Fallback: system default browser
		window.open(url, '_blank');
	}

	// ── Publish toggle ────────────────────────────────────────────────────────

	/** Name of the publish field from the server settings. */
	async publishField(): Promise<string> {
		try {
			return (await this.api.adminGetSettings()).publish_field || 'published';
		} catch {
			return 'published'; // readable by admins only
		}
	}

	async togglePublishField(file: TFile | null = this.app.workspace.getActiveFile()) {
		if (file?.extension !== 'md') {
			new Notice('Keine Notiz geöffnet.');
			return;
		}
		const field = await this.publishField();
		const content = await this.app.vault.process(file, text => toggleFrontmatterBool(text, field));
		new Notice(getFrontmatterBool(content, field)
			? `„${file.basename}“ wird mit der nächsten Synchronisierung veröffentlicht.`
			: `„${file.basename}“ wird mit der nächsten Synchronisierung verborgen.`);
	}
}

function uuid(): string {
	return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
		const r = Math.random() * 16 | 0;
		return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
	});
}
