export interface UploadProgress {
	remaining: number;
	total: number;
	/** Estimated, `null` until there is enough to go by */
	seconds: number | null;
}

/** What a file costs on top of its bytes, so that many small files are not underestimated. */
const FILE_COST = 64 * 1024;
/** The estimate follows the speed of this period (ms). */
const WINDOW = 20_000;
const MIN_TIME = 1000;

/** Measures the uploads of a sync. Its clock only runs while a file is being uploaded. */
export class UploadMeter {
	private total: number;
	private finished = 0;
	private filesLeft: number;
	private current: { size: number; sent: number } | null = null;
	private active = 0;
	private startedAt = 0;
	private samples: { time: number; work: number }[] = [{ time: 0, work: 0 }];
	private work = 0;

	constructor(sizes: number[], private now: () => number = () => performance.now()) {
		this.total = sizes.reduce((sum, size) => sum + size, 0);
		this.filesLeft = sizes.length;
	}

	/** `planned` is the size given to the constructor, `size` the one the file has now. */
	begin(planned: number, size: number) {
		this.total += size - planned;
		this.current = { size, sent: 0 };
		this.startedAt = this.now();
	}

	/** Bytes of the current file sent so far, possibly including protocol overhead. */
	sent(bytes: number) {
		if (this.current) this.current.sent = Math.min(bytes, this.current.size);
	}

	/** Also for failed files: they are not tried again, so nothing of them remains. */
	end() {
		this.filesLeft--;
		if (!this.current) return;
		this.active += this.now() - this.startedAt;
		this.finished += this.current.size;
		this.work += this.current.size + FILE_COST;
		this.current = null;
	}

	/** A file that could not even be read. */
	skip(planned: number) {
		this.total -= planned;
		this.filesLeft--;
	}

	get progress(): UploadProgress {
		const sent = this.current?.sent ?? 0;
		const remaining = Math.max(0, this.total - this.finished - sent);
		const time = this.active + (this.current ? this.now() - this.startedAt : 0);
		const work = this.work + sent;
		this.samples.push({ time, work });
		while (this.samples.length > 2 && time - this.samples[1].time >= WINDOW) this.samples.shift();

		const first = this.samples[0];
		const speed = (work - first.work) / (time - first.time);
		const ready = time - first.time >= MIN_TIME && speed > 0;
		return {
			remaining,
			total: this.total,
			seconds: ready ? (remaining + this.filesLeft * FILE_COST) / speed / 1000 : null,
		};
	}
}
