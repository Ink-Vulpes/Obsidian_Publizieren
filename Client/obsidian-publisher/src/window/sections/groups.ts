import { ButtonComponent, Notice, Setting } from 'obsidian';
import type { Group, UserWithPermissions } from '../../api';
import { renderMembership } from '../membership';
import { Section, SplitPane, busy, confirmAction, emptyState, listRow, setSubtitle, settingGroup } from '../section';

function memberCount(group: Group): string {
	const n = group.members.length;
	return `${n} ${n === 1 ? 'Mitglied' : 'Mitglieder'}`;
}

export class GroupsSection extends Section {
	private createBtn = this.addAction('Neue Gruppe', () => this.create()).setCta();
	private pane: SplitPane | null = null;

	refresh() { return this.reload(); }

	/** Reloads the list and opens the group with the given id, if any. */
	private reload(openId?: number) {
		this.pane = null;
		return this.load(
			this.bodyEl,
			() => Promise.all([this.api.adminListGroups(), this.api.adminListUsers()]),
			([groups, users]) => {
				const pane = this.pane = new SplitPane(this.bodyEl, 'Wähle eine Gruppe, um Zugriff und Mitglieder zu bearbeiten.');
				if (groups.length === 0) emptyState(pane.listEl, 'Noch keine Gruppen.');
				for (const group of groups) {
					const open = (row: HTMLElement) => this.open(pane, row, group, users);
					const row = listRow(pane.listEl, group.name, memberCount(group), open);
					if (group.id === openId) open(row);
				}
			},
		);
	}

	private open(pane: SplitPane, row: HTMLElement, group: Group, users: UserWithPermissions[]) {
		const el = pane.open(row, group.name);

		const access = settingGroup(
			el, 'Zugriff per Abfrage',
			'Notizen, die alle Bedingungen erfüllen, sind für die Gruppe sichtbar. Eine Bedingung pro Zeile.',
		).createDiv({ cls: 'publisher-group-form' });
		const query = access.createEl('textarea', {
			cls: 'publisher-query',
			placeholder: 'tag = premium\npath starts_with Projekte/\nstatus contains fertig',
			attr: { rows: '5', spellcheck: 'false', 'aria-label': 'Abfrage' },
		});
		query.value = group.query ?? '';
		const help = access.createDiv({ cls: 'publisher-hint' });
		help.appendText('Vergleiche: ');
		for (const op of ['=', 'contains', 'starts_with']) help.createEl('code', { text: op });
		help.appendText(' Felder: ');
		for (const field of ['tag', 'path', 'title']) help.createEl('code', { text: field });
		help.appendText(' oder ein Frontmatter-Feld.');
		const save = new ButtonComponent(access.createDiv({ cls: 'publisher-form-actions' })).setButtonText('Abfrage speichern').setCta();
		save.onClick(() => busy(save, async () => {
			group.query = query.value.trim() || null;
			await this.api.adminUpdateGroup(group.id, group.query);
			new Notice(`Abfrage von „${group.name}“ gespeichert.`);
		}));

		renderMembership(settingGroup(el, 'Mitglieder'), {
			empty: 'Die Gruppe hat keine Mitglieder.',
			placeholder: 'Benutzer hinzufügen …',
			members: () => group.members.map(m => ({ id: m.id, name: m.username })),
			all: users.filter(u => !u.is_admin).map(u => ({ id: u.id, name: u.username })),
			add: async user => {
				await this.api.adminAddGroupMember(group.id, user.id);
				group.members.push({ id: user.id, username: user.name });
				setSubtitle(row, memberCount(group));
			},
			remove: async user => {
				await this.api.adminRemoveGroupMember(group.id, user.id);
				group.members = group.members.filter(m => m.id !== user.id);
				setSubtitle(row, memberCount(group));
			},
		});

		new Setting(settingGroup(el)).setName('Gruppe löschen').setDesc('Die Mitglieder behalten ihr Konto.')
			.addButton(btn => btn.setButtonText('Löschen').setWarning().onClick(async () => {
				const ok = await confirmAction(
					this.app, 'Gruppe löschen?', `Die Gruppe „${group.name}“ und ihre Abfrage werden gelöscht.`, 'Gruppe löschen');
				if (!ok) return;
				await busy(btn, async () => {
					await this.api.adminDeleteGroup(group.id);
					new Notice(`Gruppe „${group.name}“ gelöscht.`);
					await this.reload();
				});
			}));
	}

	private create() {
		if (!this.pane) return;
		const el = this.pane.open(null, 'Neue Gruppe');
		let name = '';
		const submit = () => {
			if (!name.trim()) return;
			return busy(createBtn, async () => {
				const { id } = await this.api.adminCreateGroup(name.trim());
				await this.reload(id);
			});
		};
		new Setting(settingGroup(el)).setName('Name').setDesc('Diesen Namen trägst du im Gruppen-Feld einer Notiz ein.')
			.addText(text => {
				text.setPlaceholder('premium').onChange(value => { name = value; });
				text.inputEl.addEventListener('keydown', e => { if (e.key === 'Enter') submit(); });
				text.inputEl.focus();
			});
		const createBtn = new ButtonComponent(el.createDiv({ cls: 'publisher-form-actions' }))
			.setButtonText('Gruppe erstellen').setCta().onClick(submit);
	}
}
