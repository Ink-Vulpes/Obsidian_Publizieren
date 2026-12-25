import { diffLists } from './diff';

export interface EqualBlock { type: 'equal'; lines: string[] }
export interface ConflictBlock { type: 'conflict'; local: string[]; server: string[] }
export type MergeBlock = EqualBlock | ConflictBlock;

export type Choice = { kind: 'local' | 'server' | 'both' } | { kind: 'custom'; text: string };

/** Two versions of a file, cut into shared passages and conflicts, with a choice per conflict. */
export class Merge {
	readonly blocks: MergeBlock[];
	readonly conflicts: ConflictBlock[];
	readonly choices: (Choice | null)[];
	/** Text typed for a conflict, kept while another choice is active */
	readonly drafts: (string | null)[];
	private readonly eol: string;

	constructor(readonly local: string, readonly server: string) {
		// Line endings alone are no conflict; the result keeps those of the local file.
		this.eol = local.includes('\r\n') ? '\r\n' : '\n';
		this.blocks = toBlocks(local.split(/\r?\n/), server.split(/\r?\n/));
		this.conflicts = this.blocks.filter((b): b is ConflictBlock => b.type === 'conflict');
		this.choices = this.conflicts.map(() => null);
		this.drafts = this.conflicts.map(() => null);
	}

	get decided(): number { return this.choices.filter(c => c !== null).length; }
	get isComplete(): boolean { return this.decided === this.choices.length; }

	/** The next undecided conflict after `index`, starting over at the top, or -1. */
	nextOpen(index: number): number {
		const after = this.choices.findIndex((c, i) => i > index && c === null);
		return after >= 0 ? after : this.choices.indexOf(null);
	}

	/** The lines a choice results in; without one, those of both versions. */
	linesOf(index: number, choice: Choice | null = this.choices[index]): string[] {
		const { local, server } = this.conflicts[index];
		switch (choice?.kind) {
			case 'local': return local;
			case 'server': return server;
			case 'custom': return choice.text === '' ? [] : choice.text.split('\n');
			default: return [...local, ...server];
		}
	}

	result(): string {
		let index = 0;
		return this.blocks
			.flatMap(b => b.type === 'equal' ? b.lines : this.linesOf(index++))
			.join(this.eol);
	}

	/** Keeping both makes no sense if one side is empty or a property would exist twice. */
	canKeepBoth(index: number): boolean {
		const { local, server } = this.conflicts[index];
		if (local.length === 0 || server.length === 0) return false;
		if (!this.inFrontmatter(index)) return true;
		const keys = (lines: string[]) => lines.flatMap(l => /^([^\s#:-][^:]*):/.exec(l)?.[1] ?? []);
		const ours = new Set(keys(local));
		return !keys(server).some(key => ours.has(key));
	}

	private inFrontmatter(index: number): boolean {
		const before: string[] = [];
		for (const block of this.blocks) {
			if (block === this.conflicts[index]) break;
			before.push(...(block.type === 'equal' ? block.lines : block.local));
		}
		return before[0] === '---' && !before.slice(1).includes('---');
	}
}

function toBlocks(local: string[], server: string[]): MergeBlock[] {
	const blocks: MergeBlock[] = [];
	for (const { type, item } of diffLists(server, local)) {
		let last = blocks[blocks.length - 1];
		if (type === 'equal') {
			if (last?.type !== 'equal') blocks.push(last = { type: 'equal', lines: [] });
			last.lines.push(item);
		} else {
			if (last?.type !== 'conflict') blocks.push(last = { type: 'conflict', local: [], server: [] });
			(type === 'insert' ? last.local : last.server).push(item);
		}
	}
	return blocks;
}
