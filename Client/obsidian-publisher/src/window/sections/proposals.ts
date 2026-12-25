import { ButtonComponent, Notice } from 'obsidian';
import type { Proposal } from '../../api';
import { renderChange } from '../note-preview';
import { Section, SplitPane, busy, confirmAction, emptyState, formatDateTime, listRow } from '../section';

/** Edit proposals from the website, compared with the note on the server. */
export class ProposalsSection extends Section {
	private refreshBtn = this.addIconAction('refresh-cw', 'Neu laden', () => this.refresh());

	refresh() {
		return this.load(this.bodyEl, () => this.api.adminListProposals(), proposals => {
			this.view.setBadge('proposals', proposals.length);
			if (proposals.length === 0) {
				emptyState(this.bodyEl, 'Keine offenen Änderungsanträge.');
				return;
			}
			const pane = new SplitPane(this.bodyEl, 'Wähle einen Antrag, um die vorgeschlagenen Änderungen anzusehen.');
			for (const p of proposals) {
				listRow(
					pane.listEl,
					p.note_slug,
					`${p.proposer_username}, ${formatDateTime(p.created_at)}`,
					row => this.open(pane, row, p),
				);
			}
		});
	}

	private async open(pane: SplitPane, row: HTMLElement, p: Proposal) {
		const el = pane.open(row, p.note_slug);
		const bar = el.createDiv({ cls: 'publisher-detail-bar' });
		bar.createSpan({ cls: 'publisher-hint', text: `Vorgeschlagen von ${p.proposer_username} am ${formatDateTime(p.created_at)}` });
		const reject = new ButtonComponent(bar).setButtonText('Ablehnen');
		const approve = new ButtonComponent(bar).setButtonText('Annehmen').setCta();

		reject.onClick(async () => {
			const ok = await confirmAction(this.app, 'Antrag ablehnen?', `Der Vorschlag zu „${p.note_slug}“ wird verworfen.`, 'Ablehnen');
			if (!ok) return;
			await busy(reject, async () => {
				await this.api.adminRejectProposal(p.id);
				new Notice(`Antrag zu „${p.note_slug}“ abgelehnt.`);
				await this.refresh();
			});
		});
		approve.onClick(async () => {
			const ok = await confirmAction(
				this.app,
				'Antrag annehmen?',
				`„${p.note_slug}“ wird auf dem Server überschrieben. Deine lokale Notiz folgt mit der nächsten Synchronisierung.`,
				'Annehmen',
			);
			if (!ok) return;
			await busy(approve, async () => {
				await this.api.adminApproveProposal(p.id);
				new Notice(`Antrag zu „${p.note_slug}“ angenommen.`);
				await this.refresh();
			});
		});

		if (p.message) el.createEl('blockquote', { cls: 'publisher-quote', text: p.message });
		const diffEl = el.createDiv();
		emptyState(diffEl, 'Lädt …');
		try {
			const current = await this.api.getNoteSource(p.note_slug);
			diffEl.empty();
			// Nothing of a proposal is in this vault, so no script in it is run.
			renderChange(bar, diffEl, this.previewContext(`${p.note_slug}.md`), current, p.proposed_content, null);
		} catch (e) {
			diffEl.empty();
			emptyState(diffEl, (e as Error).message, 'publisher-error');
		}
	}
}
