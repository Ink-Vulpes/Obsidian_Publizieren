import { ExtraButtonComponent, Notice, Setting } from 'obsidian';

interface Entry { id: number; name: string }

interface MembershipOptions {
	/** Current entries; read again after every change */
	members: () => Entry[];
	/** Everything that can be added */
	all: Entry[];
	empty: string;
	placeholder: string;
	add: (entry: Entry) => Promise<void>;
	remove: (entry: Entry) => Promise<void>;
}

/** Users of a group or groups of a user: list with remove buttons and a dropdown to add. */
export function renderMembership(parent: HTMLElement, options: MembershipOptions) {
	const el = parent.createDiv({ cls: 'publisher-membership' });
	const run = async (change: () => Promise<void>) => {
		try {
			await change();
		} catch (e) {
			new Notice('Fehler: ' + (e as Error).message);
		}
		render();
	};
	const render = () => {
		el.empty();
		const members = options.members();
		const tags = el.createDiv({ cls: 'publisher-tags' });
		if (members.length === 0) tags.createSpan({ cls: 'publisher-hint', text: options.empty });
		for (const member of members) {
			const tag = tags.createSpan({ cls: 'publisher-tag', text: member.name });
			new ExtraButtonComponent(tag).setIcon('x').setTooltip(`${member.name} entfernen`)
				.onClick(() => run(() => options.remove(member)));
		}
		const available = options.all.filter(e => !members.some(m => m.id === e.id));
		if (available.length === 0) return;
		new Setting(el).setClass('publisher-membership-add').addDropdown(dropdown => {
			dropdown.addOption('', options.placeholder);
			for (const entry of available) dropdown.addOption(String(entry.id), entry.name);
			dropdown.onChange(value => {
				const entry = available.find(e => String(e.id) === value);
				if (entry) run(() => options.add(entry));
			});
		});
	};
	render();
}
