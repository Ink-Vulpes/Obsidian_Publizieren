import { ButtonComponent, Notice, Setting } from 'obsidian';
import type { Group, Permissions, UserWithPermissions } from '../../api';
import { Section, SplitPane, busy, confirmAction, emptyState, listRow, setSubtitle, settingGroup } from '../section';
import { renderMembership } from '../membership';

const PERMISSIONS: { key: keyof Permissions; name: string; desc: string }[] = [
	{ key: 'can_upload', name: 'Synchronisieren', desc: 'Dateien hochladen, herunterladen und löschen' },
	{ key: 'sees_published', name: 'Sieht alle veröffentlichten Notizen', desc: 'Auch Notizen, die auf Gruppen beschränkt sind' },
	{ key: 'sees_all', name: 'Sieht alle Notizen', desc: 'Auch unveröffentlichte' },
	{ key: 'can_download', name: 'Notizen exportieren', desc: 'Als PDF, Word, Markdown und weitere Formate' },
	{ key: 'can_propose', name: 'Änderungen vorschlagen', desc: 'Anträge erscheinen unter „Änderungsanträge“' },
	{ key: 'can_use_mcp', name: 'MCP und API-Tokens', desc: 'KI-Assistenten und Skripte mit dem eigenen Zugriff verbinden' },
	{ key: 'can_manage_users', name: 'Benutzer verwalten', desc: 'Benutzer einladen und Berechtigungen ändern' },
	{ key: 'can_manage_lists', name: 'Listen verwalten', desc: '' },
	{ key: 'folder_restriction', name: 'Auf Ordner beschränken', desc: 'Nur Notizen in den unten genannten Ordnern' },
];

function groupNames(user: UserWithPermissions): string {
	return user.groups.join(', ') || 'Keine Gruppen';
}

export class UsersSection extends Section {
	private inviteBtn = this.addAction('Benutzer einladen', () => this.invite()).setCta();
	private pane: SplitPane | null = null;

	refresh() {
		this.pane = null;
		const isAdmin = !!this.view.me?.is_admin;
		return this.load(
			this.bodyEl,
			() => Promise.all([this.api.adminListUsers(), isAdmin ? this.api.adminListGroups() : []]),
			([users, groups]) => {
				const pane = this.pane = new SplitPane(this.bodyEl, 'Wähle einen Benutzer, um seine Berechtigungen zu bearbeiten.');
				for (const user of users) {
					listRow(pane.listEl, user.username, user.is_admin ? 'Admin' : groupNames(user), row => this.open(pane, row, user, groups));
				}
			},
		);
	}

	private open(pane: SplitPane, row: HTMLElement, user: UserWithPermissions, groups: Group[]) {
		const el = pane.open(row, user.username);
		if (user.is_admin) {
			emptyState(el, 'Admins haben alle Rechte. Sie lassen sich hier nicht ändern.');
			return;
		}

		const perms = { ...user.permissions };
		let folders = user.allowed_folders.join(', ');
		const items = settingGroup(el, 'Berechtigungen');
		for (const { key, name, desc } of PERMISSIONS) {
			new Setting(items).setName(name).setDesc(desc)
				.addToggle(toggle => toggle.setValue(perms[key]).onChange(value => { perms[key] = value; }));
		}
		new Setting(items).setName('Erlaubte Ordner').setDesc('Mit Komma getrennt. Gilt nur zusammen mit der Beschränkung auf Ordner.')
			.addText(text => text.setPlaceholder('Projekte, Öffentlich').setValue(folders).onChange(value => { folders = value; }));
		const save = new ButtonComponent(el.createDiv({ cls: 'publisher-form-actions' })).setButtonText('Berechtigungen speichern').setCta();
		save.onClick(() => busy(save, async () => {
			const list = folders.split(',').map(f => f.trim()).filter(Boolean);
			await this.api.adminUpdatePermissions(user.id, perms, list);
			user.permissions = { ...perms };
			user.allowed_folders = list;
			new Notice(`Berechtigungen von „${user.username}“ gespeichert.`);
		}));

		if (!this.view.me?.is_admin) return; // groups and deletion are for admins

		renderMembership(settingGroup(el, 'Gruppen'), {
			empty: 'Der Benutzer ist in keiner Gruppe.',
			placeholder: 'Zu Gruppe hinzufügen …',
			members: () => user.groups.map(name => ({ id: groups.find(g => g.name === name)?.id ?? 0, name })),
			all: groups.map(g => ({ id: g.id, name: g.name })),
			add: async group => {
				await this.api.adminAddGroupMember(group.id, user.id);
				user.groups.push(group.name);
				setSubtitle(row, groupNames(user));
			},
			remove: async group => {
				await this.api.adminRemoveGroupMember(group.id, user.id);
				user.groups.remove(group.name);
				setSubtitle(row, groupNames(user));
			},
		});

		new Setting(settingGroup(el)).setName('Benutzer löschen').setDesc('Entfernt das Konto und seine Berechtigungen.')
			.addButton(btn => btn.setButtonText('Löschen').setWarning().onClick(async () => {
				const ok = await confirmAction(
					this.app, 'Benutzer löschen?', `Das Konto „${user.username}“ wird endgültig gelöscht.`, 'Benutzer löschen');
				if (!ok) return;
				await busy(btn, async () => {
					await this.api.adminDeleteUser(user.id);
					new Notice(`„${user.username}“ gelöscht.`);
					await this.refresh();
				});
			}));
	}

	private invite() {
		return busy(this.inviteBtn, async () => {
			const { url, expires_hours } = await this.api.adminCreateInvite();
			if (!this.pane) return;
			const el = this.pane.open(null, 'Einladung');
			new Setting(settingGroup(el))
				.setName('Einladungslink')
				.setDesc(`Gilt ${expires_hours} Stunden und für ein Konto.`)
				.addText(text => {
					text.setValue(url).inputEl.readOnly = true;
					text.inputEl.addClass('publisher-wide-input');
				})
				.addButton(btn => btn.setButtonText('Kopieren').onClick(async () => {
					await btn.buttonEl.win.navigator.clipboard.writeText(url);
					new Notice('Einladungslink kopiert.');
				}));
		});
	}
}
