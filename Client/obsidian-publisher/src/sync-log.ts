import type { ApiClient, SyncLogItem, SyncRunReport } from './api';

const MAX_PENDING = 200;

/**
 * Reports finished sync runs to the server's sync log. Runs that could not be sent
 * (server unreachable) stay in the outbox and are sent the next time.
 */
export class SyncLog {
	private flushing: Promise<void> | null = null;

	constructor(
		private api: ApiClient,
		private outbox: SyncRunReport[],
		private save: () => Promise<void>,
	) {}

	get pending(): SyncRunReport[] {
		return this.outbox;
	}

	async record(run: SyncRunReport): Promise<void> {
		this.outbox.push(run);
		if (this.outbox.length > MAX_PENDING) this.outbox.splice(0, this.outbox.length - MAX_PENDING);
		await this.save();
		// A run already being sent may miss this one, so always start another pass afterwards.
		if (this.flushing) await this.flushing;
		await this.flush();
	}

	/** Sends the outbox, oldest first; stops at the first failure. */
	flush(): Promise<void> {
		this.flushing ??= this.send().finally(() => { this.flushing = null; });
		return this.flushing;
	}

	private async send(): Promise<void> {
		while (this.outbox.length > 0) {
			const run = this.outbox[0];
			try {
				await this.api.logSync(run);
			} catch (e) {
				console.warn('Publizieren: Sync-Protokoll nicht übertragen', e);
				return;
			}
			this.outbox.remove(run);
			await this.save();
		}
	}
}

export function countErrors(items: SyncLogItem[]): number {
	return items.filter(i => i.error).length;
}

/** Entry of the local log kept by plugin versions up to 1.0.18. */
export interface LegacyLogEntry {
	timestamp: number;
	push: string[];
	pull: string[];
	deleteRemote: string[];
	deleteLocal: string[];
	errors: string[];
}

export function fromLegacy(entries: LegacyLogEntry[], deviceId: string, deviceName: string): SyncRunReport[] {
	return entries.flatMap(entry => {
		const of = (action: SyncLogItem['action'], paths: string[]) => paths.map((path): SyncLogItem => {
			// Failed files were listed twice: under their action and as "path: message".
			const error = entry.errors.find(e => e.startsWith(`${path}: `));
			return { action, path, error: error?.slice(path.length + 2) };
		});
		const items = [
			...of('upload', entry.push),
			...of('download', entry.pull),
			...of('delete_remote', entry.deleteRemote),
			...of('delete_local', entry.deleteLocal),
		];
		if (items.length === 0) return [];
		return [{
			run_id: `legacy-${deviceId.slice(0, 40)}-${entry.timestamp}`,
			device_id: deviceId,
			device_name: deviceName,
			trigger: 'auto' as const,
			started_at: entry.timestamp,
			finished_at: entry.timestamp,
			items,
		}];
	});
}
