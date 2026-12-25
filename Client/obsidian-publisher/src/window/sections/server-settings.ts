import { ButtonComponent, Notice, Setting } from 'obsidian';
import { Section, busy, settingGroup } from '../section';

export class ServerSettingsSection extends Section {
	refresh() {
		return this.load(this.bodyEl, () => this.api.adminGetSettings(), settings => {
			const items = settingGroup(this.bodyEl);
			new Setting(items)
				.setName('Feld für die Veröffentlichung')
				.setDesc('Frontmatter-Feld, das eine Notiz mit „true“ veröffentlicht. Leer lassen, um alle Notizen zu veröffentlichen.')
				.addText(text => text.setPlaceholder('published').setValue(settings.publish_field)
					.onChange(value => { settings.publish_field = value.trim(); }));
			new Setting(items)
				.setName('Feld für Gruppen')
				.setDesc('Frontmatter-Feld mit den Gruppen, die eine Notiz sehen dürfen.')
				.addText(text => text.setPlaceholder('group').setValue(settings.group_field)
					.onChange(value => { settings.group_field = value.trim(); }));
			const save = new ButtonComponent(this.bodyEl.createDiv({ cls: 'publisher-form-actions' })).setButtonText('Speichern').setCta();
			save.onClick(() => busy(save, async () => {
				await this.api.adminSetSettings({ ...settings, group_field: settings.group_field || 'group' });
				new Notice('Server-Einstellungen gespeichert.');
			}));
		});
	}
}
