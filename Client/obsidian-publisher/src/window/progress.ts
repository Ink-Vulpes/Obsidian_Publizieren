import { ProgressBarComponent } from 'obsidian';
import type ObsidianPublisher from '../main';
import { formatDuration, formatSize } from '../utils/format';

/** Progress of the running sync; hidden while none runs. */
export class SyncProgressBar {
	private readonly el: HTMLElement;
	private readonly textEl: HTMLElement;
	private readonly uploadEl: HTMLElement;
	private readonly bar: ProgressBarComponent;

	constructor(parent: HTMLElement, private plugin: ObsidianPublisher) {
		this.el = parent.createDiv({ cls: 'publisher-progress' });
		this.textEl = this.el.createDiv({ cls: 'publisher-progress-text' });
		this.uploadEl = this.el.createDiv({ cls: 'publisher-progress-text' });
		this.bar = new ProgressBarComponent(this.el);
		this.update();
	}

	update() {
		const { progress } = this.plugin;
		this.el.toggle(!!progress);
		if (!progress) return;
		const { message, done, total, upload } = progress;
		this.textEl.setText(total > 0 ? `${Math.floor(done)} von ${total}: ${message}` : message);
		this.uploadEl.toggle(!!upload);
		if (upload) {
			const time = upload.seconds === null ? 'Restzeit wird berechnet …' : `${formatDuration(upload.seconds)} verbleibend`;
			this.uploadEl.setText(`Noch ${formatSize(upload.remaining)} von ${formatSize(upload.total)} hochzuladen, ${time}`);
		}
		this.bar.setValue(total > 0 ? (done / total) * 100 : 0);
	}
}
