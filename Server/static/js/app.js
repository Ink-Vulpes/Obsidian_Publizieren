/* app.js — dark mode, explorer, callout folds, TOC highlight */

// ── Dark mode ────────────────────────────────────────────────────────────────
(function initTheme() {
  const stored = localStorage.getItem('theme');
  const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  const theme = stored || preferred;
  document.documentElement.setAttribute('data-theme', theme);
})();

document.addEventListener('DOMContentLoaded', function () {
  // ── Dark mode toggle ───────────────────────────────────────────────────────
  const toggle = document.getElementById('darkmode-toggle');
  const sunIcon = document.getElementById('icon-sun');
  const moonIcon = document.getElementById('icon-moon');

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    if (sunIcon && moonIcon) {
      sunIcon.style.display = theme === 'dark' ? 'none' : '';
      moonIcon.style.display = theme === 'dark' ? '' : 'none';
    }
  }

  // Initialize icon state
  const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
  applyTheme(currentTheme);

  if (toggle) {
    toggle.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
    });
  }

  // ── Explorer toggle ────────────────────────────────────────────────────────
  const explorerToggle = document.getElementById('explorer-toggle');
  const explorerContent = document.getElementById('explorer-content');
  if (explorerToggle && explorerContent) {
    explorerToggle.addEventListener('click', () => {
      const expanded = explorerToggle.getAttribute('aria-expanded') === 'true';
      explorerToggle.setAttribute('aria-expanded', String(!expanded));
      explorerContent.style.display = expanded ? 'none' : '';
    });
  }

  // ── File tree ──────────────────────────────────────────────────────────────
  const treeContainer = document.getElementById('explorer-content');
  if (treeContainer) {
    loadFileTree(treeContainer);
  }

  // ── Metadata links ─────────────────────────────────────────────────────────
  renderMetadataLinks();

  // ── Callout folds ──────────────────────────────────────────────────────────
  document.querySelectorAll('.callout.foldable .callout-title').forEach(title => {
    title.addEventListener('click', () => {
      title.closest('.callout').classList.toggle('collapsed');
    });
  });

  // ── TOC active-heading tracking ────────────────────────────────────────────
  const tocLinks = document.querySelectorAll('.toc-item');
  if (tocLinks.length > 0) {
    const observer = new IntersectionObserver(
      entries => {
        let topmost = null;
        entries.forEach(e => {
          if (e.isIntersecting) topmost = e;
        });
        if (topmost) {
          const id = topmost.target.id;
          tocLinks.forEach(l => {
            l.classList.toggle('active', l.getAttribute('href') === '#' + id);
          });
        }
      },
      { rootMargin: '0px 0px -80% 0px', threshold: 0 }
    );
    document.querySelectorAll('.markdown-body h1, .markdown-body h2, .markdown-body h3, .markdown-body h4').forEach(h => {
      if (h.id) observer.observe(h);
    });
  }

  // ── Sidebar panel management ───────────────────────────────────────────────
  (function initSidebars() {
    const leftSidebar  = document.getElementById('left');
    const rightSidebar = document.getElementById('right');
    const backdrop     = document.getElementById('sidebar-backdrop');
    const leftBtn      = document.getElementById('left-sidebar-toggle-btn');
    const rightBtn     = document.getElementById('right-sidebar-toggle-btn');
    const leftFab      = document.getElementById('left-fab');
    const rightFab     = document.getElementById('right-fab');

    if (!leftSidebar || !rightSidebar) return;

    const BP_RIGHT_FLOAT = 1200; // right sidebar floats below this
    const BP_LEFT_FLOAT  = 768;  // left sidebar floats below this

    function isRightFloating() { return window.innerWidth <= BP_RIGHT_FLOAT; }
    function isLeftFloating()  { return window.innerWidth <= BP_LEFT_FLOAT; }

    function getState(key)    { try { return localStorage.getItem(key); } catch { return null; } }
    function setState(key, v) { try { if (v == null) localStorage.removeItem(key); else localStorage.setItem(key, v); } catch {} }

    function updateBackdrop() {
      const anyFloat = leftSidebar.classList.contains('float-open') || rightSidebar.classList.contains('float-open');
      if (backdrop) backdrop.classList.toggle('visible', anyFloat);
    }

    function applyLeft() {
      const floating = isLeftFloating();
      if (floating) {
        document.body.classList.remove('left-collapsed');
        const open = getState('left') === 'float-open';
        leftSidebar.classList.toggle('float-open', open);
        if (leftFab) leftFab.classList.toggle('fab-visible', !open);
      } else {
        leftSidebar.classList.remove('float-open');
        if (leftFab) leftFab.classList.remove('fab-visible');
        document.body.classList.toggle('left-collapsed', getState('left') === 'collapsed');
      }
    }

    function applyRight() {
      const floating = isRightFloating();
      if (floating) {
        document.body.classList.remove('right-collapsed');
        const open = getState('right') === 'float-open';
        rightSidebar.classList.toggle('float-open', open);
        if (rightFab) rightFab.classList.toggle('fab-visible', !open);
      } else {
        rightSidebar.classList.remove('float-open');
        if (rightFab) rightFab.classList.remove('fab-visible');
        document.body.classList.toggle('right-collapsed', getState('right') === 'collapsed');
      }
    }

    function toggleLeft() {
      if (isLeftFloating()) {
        const opening = !leftSidebar.classList.contains('float-open');
        leftSidebar.classList.toggle('float-open', opening);
        if (leftFab) leftFab.classList.toggle('fab-visible', !opening);
        setState('left', opening ? 'float-open' : null);
      } else {
        const collapsing = !document.body.classList.contains('left-collapsed');
        document.body.classList.toggle('left-collapsed', collapsing);
        setState('left', collapsing ? 'collapsed' : null);
      }
      updateBackdrop();
    }

    function toggleRight() {
      if (isRightFloating()) {
        const opening = !rightSidebar.classList.contains('float-open');
        rightSidebar.classList.toggle('float-open', opening);
        if (rightFab) rightFab.classList.toggle('fab-visible', !opening);
        setState('right', opening ? 'float-open' : null);
      } else {
        const collapsing = !document.body.classList.contains('right-collapsed');
        document.body.classList.toggle('right-collapsed', collapsing);
        setState('right', collapsing ? 'collapsed' : null);
      }
      updateBackdrop();
    }

    function closeAllFloating() {
      leftSidebar.classList.remove('float-open');
      rightSidebar.classList.remove('float-open');
      if (leftFab && isLeftFloating())   leftFab.classList.add('fab-visible');
      if (rightFab && isRightFloating()) rightFab.classList.add('fab-visible');
      if (getState('left')  === 'float-open') setState('left',  null);
      if (getState('right') === 'float-open') setState('right', null);
      updateBackdrop();
    }

    // Init
    applyLeft();
    applyRight();
    updateBackdrop();

    // Buttons
    if (leftBtn)  leftBtn.addEventListener('click',  toggleLeft);
    if (rightBtn) rightBtn.addEventListener('click', toggleRight);
    if (leftFab)  leftFab.addEventListener('click',  toggleLeft);
    if (rightFab) rightFab.addEventListener('click', toggleRight);
    if (backdrop) backdrop.addEventListener('click', closeAllFloating);

    // Resize: re-apply states when crossing breakpoints
    let prevRightFloat = isRightFloating();
    let prevLeftFloat  = isLeftFloating();
    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const curRightFloat = isRightFloating();
        const curLeftFloat  = isLeftFloating();
        if (curRightFloat !== prevRightFloat) { prevRightFloat = curRightFloat; applyRight(); updateBackdrop(); }
        if (curLeftFloat  !== prevLeftFloat)  { prevLeftFloat  = curLeftFloat;  applyLeft();  updateBackdrop(); }
      }, 80);
    });
  })();

  // ── Note actions: download menu ────────────────────────────────────────────
  (function initDownloadMenu() {
    const btn  = document.getElementById('download-menu-btn');
    const menu = document.getElementById('download-menu');
    if (!btn || !menu) return;

    function setOpen(open) {
      menu.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
    }

    btn.addEventListener('click', e => {
      e.stopPropagation();
      setOpen(menu.hidden);
      if (!menu.hidden) menu.querySelector('a')?.focus();
    });
    menu.addEventListener('click', e => {
      if (e.target.closest('a')) setOpen(false);
    });
    document.addEventListener('click', e => {
      if (!menu.hidden && !menu.contains(e.target)) setOpen(false);
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !menu.hidden) {
        setOpen(false);
        btn.focus();
      }
    });
  })();

  // ── Reload link ────────────────────────────────────────────────────────────
  const reloadLink = document.getElementById('reload-link');
  if (reloadLink) {
    reloadLink.addEventListener('click', async e => {
      e.preventDefault();
      reloadLink.textContent = '↻ Reloading…';
      try {
        const res = await fetch('/api/reload');
        const data = await res.json();
        reloadLink.textContent = `✓ ${data.notes} notes`;
        setTimeout(() => { reloadLink.textContent = '↻ Reload'; }, 2000);
      } catch {
        reloadLink.textContent = '✗ Error';
        setTimeout(() => { reloadLink.textContent = '↻ Reload'; }, 2000);
      }
    });
  }
});

// ── Metadata value link rendering ─────────────────────────────────────────────
// Convert Obsidian wikilinks [[...]] and Markdown links [text](url) inside
// .metadata-value spans to actual <a> elements.
function renderMetadataLinks() {
  document.querySelectorAll('.metadata-value').forEach(el => {
    const text = el.textContent;
    el.innerHTML = metaValueToHtml(text);
  });
}

function metaValueToHtml(text) {
  // Single wikilinks [[...]] and Markdown links [text](url) are handled
  // directly — check before list detection so [[Note]] isn't stripped to [Note]
  // by the list bracket regex.
  if (isSingleLink(text)) {
    return singleItemToHtml(text);
  }
  // List values: [item1, item2, ...] — split each item and render separately.
  const listMatch = text.match(/^\[(.+)\]$/);
  if (listMatch) {
    const items = splitListItems(listMatch[1]);
    if (items.length > 1 || !isSingleLink(listMatch[1])) {
      return items.map(item => '<span class="meta-list-item">' + singleItemToHtml(item.trim()) + '</span>').join('');
    }
  }
  return singleItemToHtml(text);
}

function singleItemToHtml(text) {
  // Markdown link: [Display Text](URL)
  const mdLink = text.match(/^\[([^\]]*)\]\(([^)]+)\)$/);
  if (mdLink) {
    const label = esc(mdLink[1]) || esc(mdLink[2]);
    const href = esc(mdLink[2]);
    const isExternal = /^https?:\/\//.test(mdLink[2]);
    return `<a href="${href}"${isExternal ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;
  }
  // Obsidian wikilink: [[path|alias]] or [[path]]
  const wikiLink = text.match(/^\[\[([^\]|#]+?)(?:\|([^\]]+))?\]\]$/);
  if (wikiLink) {
    const path = wikiLink[1].trim();
    const alias = wikiLink[2] ? wikiLink[2].trim() : path;
    // Skip wikilinks to file attachments (images, pdfs, etc.)
    if (/\.(png|jpg|jpeg|gif|webp|svg|pdf|mp4|mov|excalidraw|canvas|base)$/i.test(path)) {
      return esc(alias);
    }
    return `<a href="/note/${encodeURIComponent(path)}">${esc(alias)}</a>`;
  }
  return esc(text);
}

// Split "item1, [[link with, comma]], item2" on ", " outside brackets.
function splitListItems(str) {
  const items = [];
  let depth = 0, current = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '[') { depth++; current += ch; }
    else if (ch === ']') { depth--; current += ch; }
    else if (ch === ',' && depth === 0) { items.push(current); current = ''; if (str[i+1] === ' ') i++; }
    else { current += ch; }
  }
  if (current) items.push(current);
  return items;
}

function isSingleLink(text) {
  return /^\[\[.+\]\]$/.test(text) || /^\[.+\]\(.+\)$/.test(text);
}

// ── File tree loader & renderer ───────────────────────────────────────────────
async function loadFileTree(container) {
  try {
    const res = await fetch('/api/files');
    const nodes = await res.json();
    const currentSlug = window.__SLUG__ || '';
    container.innerHTML = '';
    renderTreeNodes(nodes, container, currentSlug);
    // Auto-open folder containing current note
    if (currentSlug) {
      const active = container.querySelector('a.active');
      if (active) {
        let parent = active.closest('.tree-folder');
        while (parent) {
          parent.classList.add('open');
          parent = parent.parentElement && parent.parentElement.closest('.tree-folder');
        }
      }
    }
  } catch (e) {
    container.innerHTML = '<p style="font-size:.8rem;color:var(--gray);padding:.5rem">No notes yet.</p>';
  }
}

function renderTreeNodes(nodes, container, currentSlug) {
  for (const node of nodes) {
    if (node.type === 'folder') {
      const folder = document.createElement('div');
      folder.className = 'tree-folder';
      const header = document.createElement('div');
      header.className = 'tree-folder-header';
      header.innerHTML = `<span class="tree-folder-icon">▶</span><span class="tree-folder-name">${esc(node.name)}</span>`;
      header.addEventListener('click', () => folder.classList.toggle('open'));
      folder.appendChild(header);
      const children = document.createElement('div');
      children.className = 'tree-children';
      renderTreeNodes(node.children || [], children, currentSlug);
      folder.appendChild(children);
      container.appendChild(folder);
    } else {
      const file = document.createElement('div');
      file.className = 'tree-file';
      const icon = kindIcon(node.kind);
      const a = document.createElement('a');
      a.href = '/note/' + node.slug;
      if (node.kind) a.dataset.kind = node.kind;
      a.innerHTML = `<span class="tree-file-icon">${icon}</span>${esc(node.name)}`;
      if (node.slug === currentSlug) a.classList.add('active');
      file.appendChild(a);
      container.appendChild(file);
    }
  }
}

function kindIcon(kind) {
  if (kind === 'canvas') return '⬡';
  if (kind === 'excalidraw') return '✏';
  if (kind === 'base') return '<svg xmlns="http://www.w3.org/2000/svg" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align:-1px;opacity:.7"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/></svg>';
  return '◦';
}

function esc(s) {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
