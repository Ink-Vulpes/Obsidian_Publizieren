import { ItemView, setIcon } from 'obsidian';
import type { ViewStateResult, WorkspaceLeaf } from 'obsidian';
import type ObsidianPublisher from '../main';
import type { UserWithPermissions } from '../api';
import { onEnter } from './section';
import type { Section } from './section';
import { OverviewSection } from './sections/overview';
import { ChangesSection } from './sections/changes';
import { LogSection } from './sections/log';
import { ProposalsSection } from './sections/proposals';
import { NoteAccessSection } from './sections/note-access';
import { UsersSection } from './sections/users';
import { GroupsSection } from './sections/groups';
import { ServerSettingsSection } from './sections/server-settings';
import { SettingsSection } from './sections/settings';

export const PUBLISHER_VIEW_TYPE = 'obsidian-publisher';

export type SectionId =
	| 'overview' | 'changes' | 'log'
	| 'proposals' | 'access' | 'users' | 'groups' | 'server'
	| 'settings';

interface SectionDef {
	id: SectionId;
	title: string;
	icon: string;
	group: string;
	create: new (plugin: ObsidianPublisher, view: PublisherView, parent: HTMLElement, title: string) => Section;
	/** Server right the section needs; without it the section is hidden */
	allowed?: (me: UserWithPermissions) => boolean;
}

const isAdmin = (me: UserWithPermissions) => me.is_admin;

const SECTIONS: SectionDef[] = [
	{ id: 'overview', title: 'Übersicht', icon: 'layout-dashboard', group: 'Vault', create: OverviewSection },
	{ id: 'changes', title: 'Änderungen', icon: 'git-compare', group: 'Vault', create: ChangesSection },
	{ id: 'log', title: 'Sync-Protokoll', icon: 'history', group: 'Vault', create: LogSection },
	{ id: 'proposals', title: 'Änderungsanträge', icon: 'file-diff', group: 'Server', create: ProposalsSection, allowed: isAdmin },
	{ id: 'access', title: 'Notiz-Zugriff', icon: 'lock', group: 'Server', create: NoteAccessSection, allowed: isAdmin },
	{ id: 'users', title: 'Benutzer', icon: 'user', group: 'Server', create: UsersSection, allowed: me => me.is_admin || me.permissions.can_manage_users },
	{ id: 'groups', title: 'Gruppen', icon: 'users', group: 'Server', create: GroupsSection, allowed: isAdmin },
	{ id: 'server', title: 'Server-Einstellungen', icon: 'server', group: 'Server', create: ServerSettingsSection, allowed: isAdmin },
	{ id: 'settings', title: 'Einstellungen', icon: 'settings', group: 'Plugin', create: SettingsSection },
];

/** The plugin window: navigation on the left, the selected section on the right. */
export class PublisherView extends ItemView {
	/** The signed-in account; `null` until the server answered */
	me: UserWithPermissions | null = null;
	/** Why there is no account, e.g. wrong password or server unreachable */
	connectionError: string | null = null;

	private current: SectionId = 'overview';
	private sections = new Map<SectionId, Section>();
	private badges = new Map<SectionId, number>();
	private navEl: HTMLElement;
	private mainEl: HTMLElement;
	private connecting: Promise<void> | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: ObsidianPublisher) {
		super(leaf);
		this.navigation = false;
	}

	getViewType() { return PUBLISHER_VIEW_TYPE; }
	getDisplayText() { return 'Publizieren'; }
	getIcon() { return 'globe'; }

	getState(): Record<string, unknown> {
		return { ...super.getState(), section: this.current };
	}

	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		await super.setState(state, result);
		const section = (state as { section?: SectionId } | null)?.section;
		if (section && section !== this.current) this.navigate(section);
	}

	async onOpen() {
		this.contentEl.empty();
		this.contentEl.addClass('publisher-window');
		this.navEl = this.contentEl.createDiv({ cls: 'publisher-nav', attr: { role: 'navigation' } });
		this.mainEl = this.contentEl.createDiv({ cls: 'publisher-main' });

		this.registerEvent(this.plugin.events.on('progress', () => this.shown?.onProgress()));
		this.registerEvent(this.plugin.events.on('sync-done', () => {
			this.setBadge('changes', 0); // set again when the changes are recomputed
			this.shown?.onSyncDone();
		}));
		this.registerEvent(this.plugin.events.on('settings', () => this.reconnect()));
		this.registerEvent(this.app.workspace.on('file-open', () => {
			if (this.current === 'overview') this.shown?.refresh();
		}));

		this.navigate(this.current);
		this.reconnect();
	}

	private get shown(): Section | undefined { return this.sections.get(this.current); }

	navigate(id: SectionId) {
		if (!this.mainEl) { // state restored before the view was opened
			this.current = id;
			return;
		}
		const def = SECTIONS.find(s => s.id === id) ?? SECTIONS[0];
		this.current = def.id;
		for (const section of this.sections.values()) section.el.hide();
		let section = this.sections.get(def.id);
		if (!section) {
			section = new def.create(this.plugin, this, this.mainEl, def.title);
			this.sections.set(def.id, section);
		}
		section.el.show();
		section.refresh();
		this.renderNav();
		this.app.workspace.requestSaveLayout();
	}

	/** Shows a count next to a navigation entry, e.g. the number of open changes. */
	setBadge(id: SectionId, count: number) {
		this.badges.set(id, count);
		this.renderNav();
	}

	/** Signs in again and updates which sections are available. */
	reconnect(): Promise<void> {
		this.connecting ??= this.connect().finally(() => { this.connecting = null; });
		return this.connecting;
	}

	private async connect() {
		if (!this.plugin.isConfigured) {
			this.me = null;
			this.connectionError = null;
		} else {
			try {
				this.me = await this.plugin.api.me();
				this.connectionError = null;
			} catch (e) {
				this.me = null;
				this.connectionError = (e as Error).message;
			}
		}
		if (!SECTIONS.some(s => s.id === this.current && this.isAvailable(s))) this.navigate('overview');
		else if (this.current === 'overview') this.shown?.refresh();
		this.renderNav();
	}

	private isAvailable(def: SectionDef): boolean {
		return !def.allowed || (!!this.me && def.allowed(this.me));
	}

	private renderNav() {
		this.navEl.empty();
		let group = '';
		for (const def of SECTIONS) {
			if (!this.isAvailable(def)) continue;
			if (def.group !== group) {
				group = def.group;
				this.navEl.createDiv({ cls: 'publisher-nav-group', text: group });
			}
			const active = def.id === this.current;
			const item = this.navEl.createDiv({
				cls: 'publisher-nav-item' + (active ? ' is-active' : ''),
				attr: { role: 'button', tabindex: '0', 'aria-label': def.title, 'data-tooltip-delay': '800', ...(active ? { 'aria-current': 'page' } : {}) },
			});
			setIcon(item.createSpan({ cls: 'publisher-nav-icon' }), def.icon);
			item.createSpan({ cls: 'publisher-nav-label', text: def.title });
			const count = this.badges.get(def.id) ?? 0;
			if (count > 0) item.createSpan({ cls: 'publisher-count', text: String(count) });
			item.onclick = () => this.navigate(def.id);
			onEnter(item, () => this.navigate(def.id));
		}
	}
}
