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

  // ── Note actions: download and language menus ─────────────────────────────
  (function initNoteMenus() {
    const menus = Array.from(document.querySelectorAll('.note-actions .note-action[aria-controls]'))
      .map(btn => ({ btn, menu: document.getElementById(btn.getAttribute('aria-controls')) }))
      .filter(m => m.menu);
    if (!menus.length) return;

    function setOpen(m, open) {
      m.menu.hidden = !open;
      m.btn.setAttribute('aria-expanded', String(open));
    }

    menus.forEach(m => {
      m.btn.addEventListener('click', e => {
        e.stopPropagation();
        const open = m.menu.hidden;
        menus.forEach(other => { if (other !== m) setOpen(other, false); });
        setOpen(m, open);
        if (open) (m.menu.querySelector('a.is-current') || m.menu.querySelector('a'))?.focus();
      });
      m.menu.addEventListener('click', e => {
        if (e.target.closest('a')) setOpen(m, false);
      });
    });
    document.addEventListener('click', e => {
      menus.forEach(m => { if (!m.menu.hidden && !m.menu.contains(e.target)) setOpen(m, false); });
    });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      const open = menus.find(m => !m.menu.hidden);
      if (open) {
        setOpen(open, false);
        open.btn.focus();
      }
    });
  })();

  // ── Report an error on any page (dialog, mailed by POST /api/report) ───────
  (function initReportDialog() {
    const btn = document.getElementById('report-btn');
    const dialog = document.getElementById('report-dialog');
    if (!btn || !dialog || typeof dialog.showModal !== 'function') return;
    const form = dialog.querySelector('#report-form');
    const status = dialog.querySelector('#report-status');
    const submit = dialog.querySelector('#report-submit');
    const cancel = dialog.querySelector('.report-foot [data-report-close]');
    let selection = '';

    function setStatus(text, kind) {
      status.textContent = text || '';
      status.className = 'report-status' + (kind ? ' is-' + kind : '');
    }
    function setDone(done) {
      submit.hidden = done;
      cancel.textContent = done ? cancel.dataset.close : cancel.dataset.cancel;
      form.querySelectorAll('select, textarea, input').forEach(el => { el.disabled = done; });
    }

    const selectedText = () => String(window.getSelection() || '').trim().slice(0, 2000);
    // Read the selection before the click can clear it (keyboard use reads it on click).
    btn.addEventListener('pointerdown', () => { selection = selectedText(); });
    btn.addEventListener('click', () => {
      selection = selection || selectedText();
      if (submit.hidden) form.reset();
      setDone(false);
      setStatus('');
      if (selection) form.quote.value = selection;
      selection = '';
      // A translated page most likely gets a translation report.
      const kind = form.kind.querySelector('option[value="translation"]');
      if (kind && !form.message.value && document.querySelector('.translation-banner.translation-done')) {
        form.kind.value = 'translation';
      }
      // Pages without their own title (e.g. MCP setup) name the browser tab title.
      const subject = document.getElementById('report-subject');
      if (subject && !subject.textContent.trim()) subject.textContent = document.title;
      dialog.showModal();
      form.message.focus();
    });
    dialog.addEventListener('click', e => {
      // Backdrop clicks land on the dialog itself.
      if (e.target === dialog || e.target.closest('[data-report-close]')) dialog.close();
    });

    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!form.message.value.trim()) {
        setStatus(form.message.validationMessage || T('report_failed'), 'error');
        form.message.focus();
        return;
      }
      if (form.contact.value && !form.contact.checkValidity()) {
        setStatus(form.contact.validationMessage, 'error');
        form.contact.focus();
        return;
      }
      submit.disabled = true;
      setStatus(T('report_sending'));
      try {
        const res = await fetch('/api/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            slug: dialog.dataset.slug,
            page: location.pathname + location.search,
            title: document.getElementById('report-subject').textContent.trim(),
            kind: form.kind.value,
            quote: form.quote.value,
            message: form.message.value,
            contact: form.contact.value,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || T('report_failed'));
        setStatus(T('report_sent'), 'ok');
        setDone(true);
        cancel.focus();
      } catch (err) {
        setStatus(err.message || T('report_failed'), 'error');
      } finally {
        submit.disabled = false;
      }
    });
  })();

  // ── Reload link ────────────────────────────────────────────────────────────
  const reloadLink = document.getElementById('reload-link');
  if (reloadLink) {
    reloadLink.addEventListener('click', async e => {
      e.preventDefault();
      reloadLink.textContent = T('reloading');
      try {
        const res = await fetch('/api/reload');
        const data = await res.json();
        reloadLink.textContent = T('reloaded', { n: data.notes });
        setTimeout(() => { reloadLink.textContent = T('reload'); }, 2000);
      } catch {
        reloadLink.textContent = T('reload_error');
        setTimeout(() => { reloadLink.textContent = T('reload'); }, 2000);
      }
    });
  }
});


// ── GraphQL (session cookie auth) ─────────────────────────────────────────────
async function graphqlRequest(query, variables) {
  const resp = await fetch('/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables: variables || {} }),
  });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const result = await resp.json();
  if (result.errors && result.errors.length) throw new Error(result.errors[0].message);
  return result.data;
}

async function saveNoteGroups(slug, groups) {
  await graphqlRequest(
    'mutation($slug:String!,$groups:[String!]!){set_note_meta(slug:$slug,groups:$groups)}',
    { slug, groups },
  );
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
    container.innerHTML = '<p style="font-size:.8rem;color:var(--gray);padding:.5rem">' + T('no_notes') + '</p>';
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
