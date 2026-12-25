import { ButtonComponent, Notice, SearchComponent, Setting, setIcon } from 'obsidian';
import { Section, SplitPane, busy, emptyState, listRow, settingGroup } from '../section';

type NoteItem = { slug: string; title: string; kind: string };
type NoteMeta = Record<string, { groups?: string[] }>;

const MAX_ROWS = 200;

const KIND_ICON: Record<string, string> = {
	base: 'layout-list',
	canvas: 'layout-dashboard',
	excalidraw: 'pencil',
};

/** Groups assigned to notes on the server, without touching the files. */
export class NoteAccessSection extends Section {
	private filter = '';

	refresh() {
		return this.load(
			this.bodyEl,
			() => Promise.all([this.api.adminGetNoteList(), this.api.adminGetAllNoteMeta(), this.api.adminListGroups()]),
			([notes, meta, groups]) => {
				this.bodyEl.createDiv({
					cls: 'publisher-hint publisher-intro',
					text: 'Beschränkt Notizen auf Gruppen, ohne die Dateien zu ändern. Das hilft bei Bases und anderen Dateien ohne Frontmatter.',
				});
				this.render(notes, meta, groups.map(g => g.name));
			},
		);
	}

	private render(notes: NoteItem[], meta: NoteMeta, groupNames: string[]) {
		const pane = new SplitPane(this.bodyEl, 'Wähle eine Notiz, um ihre Gruppen festzulegen.');
		const search = new SearchComponent(pane.listEl.createDiv({ cls: 'publisher-search' }))
			.setPlaceholder('Notiz suchen …').setValue(this.filter);
		const rowsEl = pane.listEl.createDiv();
		let selected: string | null = null;

		const renderRows = () => {
			rowsEl.empty();
			const query = this.filter.toLowerCase();
			const hits = notes.filter(n => n.title.toLowerCase().includes(query) || n.slug.toLowerCase().includes(query));
			if (hits.length === 0) emptyState(rowsEl, 'Keine Notiz gefunden.');
			for (const note of hits.slice(0, MAX_ROWS)) {
				const groups = meta[note.slug]?.groups ?? [];
				const row = listRow(rowsEl, note.title, groups.length > 0 ? `Nur ${groups.join(', ')}` : note.slug, r => {
					selected = note.slug;
					edit(note, r);
				});
				row.setAttr('title', note.slug);
				row.toggleClass('is-active', note.slug === selected);
				const icon = createSpan({ cls: 'publisher-row-icon' });
				setIcon(icon, groups.length > 0 ? 'lock' : KIND_ICON[note.kind] ?? 'file-text');
				row.prepend(icon);
			}
			if (hits.length > MAX_ROWS) {
				rowsEl.createDiv({ cls: 'publisher-hint publisher-intro', text: `${hits.length - MAX_ROWS} weitere Notizen. Grenze die Suche ein.` });
			}
		};
		search.onChange(value => {
			this.filter = value;
			renderRows();
		});

		const edit = (note: NoteItem, row: HTMLElement) => {
			const el = pane.open(row, note.slug);
			let value = (meta[note.slug]?.groups ?? []).join(', ');
			new Setting(settingGroup(el))
				.setName('Gruppen')
				.setDesc('Mit Komma getrennt. Leer bedeutet keine zusätzliche Einschränkung. '
					+ (groupNames.length > 0 ? `Vorhanden: ${groupNames.join(', ')}` : 'Auf dem Server gibt es noch keine Gruppen.'))
				.addText(text => text.setPlaceholder('gruppe1, gruppe2').setValue(value).onChange(v => { value = v; }));
			const save = new ButtonComponent(el.createDiv({ cls: 'publisher-form-actions' })).setButtonText('Speichern').setCta();
			save.onClick(() => busy(save, async () => {
				const groups = value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
				await this.api.adminSetNoteMeta(note.slug, groups);
				if (groups.length > 0) meta[note.slug] = { groups };
				else delete meta[note.slug];
				new Notice(`Zugriff auf „${note.title}“ gespeichert.`);
				renderRows();
			}));
		};
		renderRows();
	}
}
