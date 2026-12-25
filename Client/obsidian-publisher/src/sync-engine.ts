import type { App, TFile } from 'obsidian';
import type { ApiClient, ManifestEntry, SyncLogItem } from './api';
import { UploadMeter } from './utils/upload-meter';
import type { UploadProgress } from './utils/upload-meter';

export interface SyncState {
	[path: string]: { checksum: string; size: number; mtime?: number };
}

export interface SyncDiff {
	push: string[];
	pull: string[];
	serverOnly: string[];  // on server but not locally — user chooses download or delete
	deleteRemote: string[];
	deleteLocal: string[];
	conflicts: string[];   // both local and server changed since last sync
}

export type ActionType = 'push' | 'pull' | 'deleteRemote' | 'deleteLocal';

export type SyncAction = { [T in ActionType]: { type: T; path: string } }[ActionType];

/** `done` includes the sent part of the current file; `upload` is set while files are left to upload. */
export type ProgressFn = (msg: string, done: number, total: number, upload?: UploadProgress) => void;

/** Shortest time between two progress reports within a file (ms) */
const PROGRESS_INTERVAL = 250;

const LOG_ACTION: Record<ActionType, SyncLogItem['action']> = {
	push: 'upload',
	pull: 'download',
	deleteRemote: 'delete_remote',
	deleteLocal: 'delete_local',
};

/** Actions of a sync without questions: local wins conflicts, server-only files are downloaded. */
export function defaultActions(diff: SyncDiff): SyncAction[] {
	const of = (type: ActionType, paths: string[]) => paths.map(path => ({ type, path }));
	return [
		...of('push', [...diff.push, ...diff.conflicts]),
		...of('pull', [...diff.pull, ...diff.serverOnly]),
		...of('deleteRemote', diff.deleteRemote),
		...of('deleteLocal', diff.deleteLocal),
	];
}

/** Written and managed by the server, never part of a sync. */
const SERVER_METADATA = '_server_metadata.json';

// These .obsidian/ files are device-specific or ephemeral and excluded from sync.
const SETTINGS_EXCLUDE_LIST = new Set([
	'.obsidian/workspace.json',                              // open tabs / panel layout — per device
	'.obsidian/workspace-mobile.json',                       // mobile layout — per device
	'.obsidian/graph.json',                                  // graph view state (zoom/pan) — per device
	'.obsidian/plugins/obsidian-publisher/data.json',        // this plugin's own settings (credentials, device id, sync state)
]);

const SETTINGS_EXCLUDE_PREFIXES = [
	'.obsidian/cache',   // internal cache directory or cache.json
];

function isSettingsExcluded(path: string): boolean {
	if (SETTINGS_EXCLUDE_LIST.has(path)) return true;
	return SETTINGS_EXCLUDE_PREFIXES.some(ex => path === ex || path.startsWith(ex + '/') || path.startsWith(ex + '.'));
}

async function sha256(buffer: ArrayBuffer): Promise<string> {
	const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
	return Array.from(new Uint8Array(hashBuffer))
		.map(b => b.toString(16).padStart(2, '0'))
		.join('');
}

export class SyncEngine {
	private app: App;
	private api: ApiClient;
	private lastSyncState: SyncState = {};

	constructor(app: App, api: ApiClient) {
		this.app = app;
		this.api = api;
	}

	loadSyncState(state: SyncState) {
		this.lastSyncState = state;
	}

	getSyncState(): SyncState {
		return { ...this.lastSyncState };
	}

	// ── Local file helpers ────────────────────────────────────────────────────

	async readLocalFile(path: string): Promise<ArrayBuffer> {
		if (path.startsWith('.obsidian/')) {
			return this.app.vault.adapter.readBinary(path);
		}
		const file = this.app.vault.getFileByPath(path);
		if (!file) throw new Error('Datei nicht gefunden');
		return this.app.vault.readBinary(file);
	}

	async writeLocalFile(path: string, data: ArrayBuffer): Promise<void> {
		if (path.startsWith('.obsidian/')) {
			const parts = path.split('/');
			if (parts.length > 1) {
				const dir = parts.slice(0, -1).join('/');
				await this.ensureAdapterDir(dir);
			}
			await this.app.vault.adapter.writeBinary(path, data);
			return;
		}
		const parts = path.split('/');
		if (parts.length > 1) {
			const dir = parts.slice(0, -1).join('/');
			if (!this.app.vault.getAbstractFileByPath(dir)) {
				await this.app.vault.createFolder(dir);
			}
		}
		const existing = this.app.vault.getFileByPath(path);
		if (existing) {
			await this.app.vault.modifyBinary(existing, data);
		} else {
			await this.app.vault.createBinary(path, data);
		}
	}

	async deleteLocalFile(path: string): Promise<void> {
		if (path.startsWith('.obsidian/')) {
			try { await this.app.vault.adapter.remove(path); } catch { /* already gone */ }
			return;
		}
		const file = this.app.vault.getFileByPath(path);
		if (file) await this.app.vault.delete(file);
	}

	private async getFileMtime(path: string): Promise<number | undefined> {
		if (path.startsWith('.obsidian/')) {
			try {
				const stat = await this.app.vault.adapter.stat(path);
				return stat?.mtime;
			} catch { return undefined; }
		}
		return this.app.vault.getFileByPath(path)?.stat.mtime;
	}

	private async getFileSize(path: string): Promise<number> {
		if (!path.startsWith('.obsidian/')) return this.app.vault.getFileByPath(path)?.stat.size ?? 0;
		try {
			return (await this.app.vault.adapter.stat(path))?.size ?? 0;
		} catch { return 0; }
	}

	private async ensureAdapterDir(dir: string): Promise<void> {
		if (!dir || dir === '.') return;
		if (await this.app.vault.adapter.exists(dir)) return;
		const parent = dir.split('/').slice(0, -1).join('/');
		if (parent) await this.ensureAdapterDir(parent);
		await this.app.vault.adapter.mkdir(dir);
	}

	// ── File discovery ────────────────────────────────────────────────────────

	private getVaultFiles(): TFile[] {
		return this.app.vault.getFiles().filter(f => f.path !== SERVER_METADATA);
	}

	private async listSettingsFiles(): Promise<{ path: string; mtime: number }[]> {
		const results: { path: string; mtime: number }[] = [];
		await this.walkAdapterDir('.obsidian', results);
		return results.filter(f => !isSettingsExcluded(f.path));
	}

	private async walkAdapterDir(
		dir: string,
		results: { path: string; mtime: number }[],
	): Promise<void> {
		try {
			const listing = await this.app.vault.adapter.list(dir);
			for (const filePath of listing.files) {
				const stat = await this.app.vault.adapter.stat(filePath);
				results.push({ path: filePath, mtime: stat?.mtime ?? 0 });
			}
			for (const subDir of listing.folders) {
				await this.walkAdapterDir(subDir, results);
			}
		} catch { /* folder does not exist yet */ }
	}

	private async getAllLocalEntries(
		syncSettings: boolean,
	): Promise<{ path: string; mtime: number }[]> {
		const entries: { path: string; mtime: number }[] = this.getVaultFiles().map(f => ({
			path: f.path,
			mtime: f.stat.mtime,
		}));
		if (syncSettings) {
			const settingsEntries = await this.listSettingsFiles();
			entries.push(...settingsEntries);
		}
		return entries;
	}

	// ── Diff ──────────────────────────────────────────────────────────────────

	async computeDiff(syncSettings = false): Promise<SyncDiff> {
		const [serverManifest, localEntries] = await Promise.all([
			this.api.getManifest(),
			this.getAllLocalEntries(syncSettings),
		]);

		const serverMap = new Map<string, ManifestEntry>(
			serverManifest.map(e => [e.path, e]),
		);
		const localMap = new Map<string, number>(
			localEntries.map(e => [e.path, e.mtime]),
		);

		const push: string[] = [];
		const pull: string[] = [];
		const serverOnly: string[] = [];
		const deleteRemote: string[] = [];
		const deleteLocal: string[] = [];
		const conflicts: string[] = [];

		// Files that exist locally
		for (const [path, mtime] of localMap) {
			const serverEntry = serverMap.get(path);
			const lastSync = this.lastSyncState[path];

			if (!serverEntry) {
				if (lastSync) {
					// Was synced before but gone from server → server deleted it
					deleteLocal.push(path);
				} else {
					push.push(path);
				}
			} else {
				const serverChanged = serverEntry.checksum !== lastSync?.checksum;
				const localMtimeSinceSync = mtime > ((lastSync?.mtime ?? 0) + 1000);

				if (!lastSync) {
					// Never synced: compute local checksum and compare
					const data = await this.readLocalFile(path);
					const localChecksum = await sha256(data);
					if (localChecksum !== serverEntry.checksum) push.push(path);
				} else if (serverChanged && localMtimeSinceSync) {
					conflicts.push(path);
				} else if (serverChanged) {
					pull.push(path);
				} else if (localMtimeSinceSync) {
					push.push(path);
				}
				// else: identical, skip
			}
		}

		// Files that exist on server but not locally
		for (const [path] of serverMap) {
			if (!localMap.has(path)) {
				// Only surface settings files as serverOnly if syncSettings is on
				if (path.startsWith('.obsidian/') && !syncSettings) continue;
				serverOnly.push(path);
			}
		}

		return { push, pull, serverOnly, deleteRemote, deleteLocal, conflicts };
	}

	// ── Execute ───────────────────────────────────────────────────────────────

	/** Runs the actions one by one; a failed file is recorded and does not stop the rest. */
	async executeActions(actions: SyncAction[], onProgress: ProgressFn): Promise<SyncLogItem[]> {
		const items: SyncLogItem[] = [];
		const uploads = actions.filter(a => a.type === 'push');
		const sizes = new Map(await Promise.all(
			uploads.map(async a => [a.path, await this.getFileSize(a.path)] as const),
		));
		const meter = new UploadMeter([...sizes.values()]);
		let uploadsLeft = uploads.length;
		for (const action of actions) {
			const report = (part = 0) => onProgress(
				action.path, items.length + part, actions.length, uploadsLeft > 0 ? meter.progress : undefined,
			);
			report();
			const item: SyncLogItem = { action: LOG_ACTION[action.type], path: action.path };
			try {
				item.size = action.type === 'push'
					? await this.upload(action.path, sizes.get(action.path) ?? 0, meter, report)
					: await this.executeOne(action);
			} catch (e) {
				item.error = (e as Error).message;
			}
			items.push(item);
			if (action.type === 'push') uploadsLeft--;
		}
		onProgress('Fertig', actions.length, actions.length);
		return items;
	}

	/** Uploads a file and returns its size. `report` gets the sent part (0 to 1) of the file. */
	private async upload(path: string, planned: number, meter: UploadMeter, report: (part: number) => void): Promise<number> {
		let data: ArrayBuffer;
		try {
			data = await this.readLocalFile(path);
		} catch (e) {
			meter.skip(planned);
			throw e;
		}
		const size = data.byteLength;
		const mtime = await this.getFileMtime(path);
		let reported = Date.now();
		meter.begin(planned, size);
		try {
			await this.api.uploadFile(path, data, mtime, bytes => {
				meter.sent(bytes);
				if (Date.now() - reported < PROGRESS_INTERVAL) return;
				reported = Date.now();
				report(size > 0 ? Math.min(1, bytes / size) : 0);
			});
		} finally {
			meter.end();
		}
		this.lastSyncState[path] = { checksum: await sha256(data), size, mtime };
		return size;
	}

	/** Returns the number of bytes transferred, if any. */
	private async executeOne(action: Exclude<SyncAction, { type: 'push' }>): Promise<number | undefined> {
		switch (action.type) {
			case 'pull': {
				const data = await this.api.downloadFile(action.path);
				await this.writeLocalFile(action.path, data);
				const checksum = await sha256(data);
				const mtime = await this.getFileMtime(action.path);
				this.lastSyncState[action.path] = { checksum, size: data.byteLength, mtime };
				return data.byteLength;
			}
			case 'deleteRemote': {
				await this.api.deleteFile(action.path);
				delete this.lastSyncState[action.path];
				return undefined;
			}
			case 'deleteLocal': {
				await this.deleteLocalFile(action.path);
				delete this.lastSyncState[action.path];
				return undefined;
			}
		}
	}

	async syncAll(onProgress: ProgressFn, syncSettings = false): Promise<SyncLogItem[]> {
		const diff = await this.computeDiff(syncSettings);
		return this.executeActions(defaultActions(diff), onProgress);
	}

	/** Downloads every file of the server into this vault, overwriting local files. */
	async pullAllFromServer(onProgress: ProgressFn, includeSettings = false): Promise<SyncLogItem[]> {
		const manifest = await this.api.getManifest();
		const actions = manifest
			.filter(e => includeSettings || !e.path.startsWith('.obsidian/'))
			.map(e => ({ type: 'pull' as const, path: e.path }));
		return this.executeActions(actions, onProgress);
	}

	/** Deletes every file on the server and uploads the local vault. */
	async resetServer(onProgress: ProgressFn, syncSettings = false): Promise<SyncLogItem[]> {
		const before = await this.api.getManifest();
		onProgress('Lösche Dateien auf dem Server …', 0, 0);
		await this.api.deleteAllFiles();
		this.lastSyncState = {};

		// The server only reports a count, so compare the file list instead.
		let left = new Set<string>();
		try {
			left = new Set((await this.api.getManifest()).map(e => e.path));
		} catch { /* the upload below reports connection problems per file */ }
		const deleted = before.map((e): SyncLogItem => ({
			action: 'delete_remote',
			path: e.path,
			error: left.has(e.path) ? 'Datei konnte nicht gelöscht werden' : undefined,
		}));

		const local = await this.getAllLocalEntries(syncSettings);
		const uploaded = await this.executeActions(
			local.map(e => ({ type: 'push' as const, path: e.path })),
			onProgress,
		);
		return [...deleted, ...uploaded];
	}
}
