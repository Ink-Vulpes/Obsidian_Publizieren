// Hover previews of note links, like Obsidian's page preview: resting the pointer on a
// link to a note shows that note in a popover (from /api/preview, same rights as the
// note page). Links inside a preview open further previews. Not on touch devices.
(function () {
  'use strict';

  if (!window.matchMedia || window.matchMedia('(hover: none)').matches) return;

  const SHOW_DELAY = 350;  // ms resting on a link before the preview opens
  const HIDE_DELAY = 300;  // ms to move the pointer from the link into the preview
  const tr = function (key) { return typeof window.T === 'function' ? window.T(key) : key; };
  const cache = new Map(); // note path → Promise<data | null>
  const stack = [];        // open previews, outermost first: { el, link }
  let showTimer = null;
  let hideTimer = null;
  let lastOver = null;

  /** The note path a link points to, or null if it is no note link worth a preview. */
  function notePath(a) {
    // Attributes, not a.href / a.target: links in SVG drawings have no string properties.
    if (!a || a.classList.contains('broken') || a.getAttribute('target') === '_blank') return null;
    if (a.closest('#left, .toc-nav, .hover-preview-title, .sidebar-fab')) return null;
    let url;
    try { url = new URL(a.getAttribute('href'), location.href); } catch (_) { return null; }
    if (url.origin !== location.origin || !url.pathname.startsWith('/note/')) return null;
    // A link to the page itself would preview what is already on screen.
    if (url.pathname === location.pathname && !a.closest('.hover-preview')) return null;
    return { path: url.pathname.slice('/note/'.length), hash: decodeURIComponent(url.hash.slice(1)) };
  }

  function load(path) {
    if (!cache.has(path)) {
      cache.set(path, fetch('/api/preview/' + path, { credentials: 'same-origin' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { cache.delete(path); return null; }));
    }
    return cache.get(path);
  }

  // ── Opening and closing ────────────────────────────────────────────────────
  function levelOf(node) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].el.contains(node) || stack[i].link.contains(node)) return i;
    }
    return -1;
  }

  function closeFrom(level) {
    while (stack.length > level) stack.pop().el.remove();
  }

  /** Keeps the previews the pointer is on (or on whose link it rests), closes the rest. */
  function trim() {
    hideTimer = null;
    closeFrom(lastOver && lastOver.isConnected ? levelOf(lastOver) + 1 : 0);
  }

  function place(el, link) {
    const r = link.getBoundingClientRect();
    const width = Math.min(480, window.innerWidth - 16);
    el.style.width = width + 'px';
    el.style.left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) + 'px';
    const below = window.innerHeight - r.bottom - 14;
    const above = r.top - 14;
    if (below >= 280 || below >= above) {
      el.style.top = (r.bottom + 6) + 'px';
      el.style.maxHeight = Math.min(440, below) + 'px';
    } else {
      el.style.bottom = (window.innerHeight - r.top + 6) + 'px';
      el.style.maxHeight = Math.min(440, above) + 'px';
    }
  }

  function open(link, target) {
    const level = levelOf(link) + 1;
    if (stack[level] && stack[level].link === link) return;
    closeFrom(level);

    const el = document.createElement('div');
    el.className = 'hover-preview';
    el.setAttribute('role', 'tooltip');
    const loading = document.createElement('div');
    loading.className = 'hover-preview-status';
    loading.textContent = tr('preview_loading');
    el.appendChild(loading);
    document.body.appendChild(el);
    place(el, link);
    stack.push({ el: el, link: link });

    load(target.path).then(function (data) {
      if (!el.isConnected) return;
      if (!data) { closeFrom(stack.findIndex(function (p) { return p.el === el; })); return; }
      fill(el, data, target);
    });
  }

  function fill(el, data, target) {
    el.innerHTML = '';
    const head = document.createElement('a');
    head.className = 'hover-preview-title';
    head.href = '/note/' + data.slug.split('/').map(encodeURIComponent).join('/');
    head.textContent = data.title;
    el.appendChild(head);

    const body = document.createElement('div');
    body.className = 'hover-preview-body markdown-body';
    if (data.kind === 'markdown') {
      body.innerHTML = data.html;
      // These are built by page scripts that only run at page load.
      body.querySelectorAll('.dataviewjs, .base-root, .bases-embed, .excalidraw-embed').forEach(function (node) {
        const note = document.createElement('div');
        note.className = 'hover-preview-placeholder';
        note.textContent = tr('preview_interactive');
        node.replaceWith(note);
      });
      if (!body.textContent.trim() && !body.querySelector('img, svg, iframe, pre')) {
        body.innerHTML = '<div class="hover-preview-status">' + tr('preview_empty') + '</div>';
      }
    } else {
      body.innerHTML = '<div class="hover-preview-status">' + tr('preview_kind_' + data.kind) + '</div>';
    }
    el.appendChild(body);

    if (target.hash) {
      const heading = body.querySelector('[id="' + CSS.escape(target.hash) + '"]');
      if (heading) el.scrollTop = heading.offsetTop - body.offsetTop + head.offsetHeight;
    }
    // Formulas; Mermaid diagrams are picked up by static/js/mermaid.js on its own.
    const mj = window.MathJax;
    if (mj && mj.startup && mj.startup.promise && mj.typesetPromise) {
      mj.startup.promise.then(function () { return mj.typesetPromise([body]); }).catch(function () {});
    }
  }

  // ── Pointer handling ───────────────────────────────────────────────────────
  document.addEventListener('mouseover', function (e) {
    lastOver = e.target;
    const keep = levelOf(e.target);
    if (keep < stack.length - 1) {
      if (!hideTimer) hideTimer = setTimeout(trim, HIDE_DELAY);
    } else if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }

    const link = e.target.closest && e.target.closest('a[href]');
    if (!link || link.contains(e.relatedTarget)) return;
    const target = notePath(link);
    if (!target) return;
    clearTimeout(showTimer);
    load(target.path); // start fetching while the pointer rests
    showTimer = setTimeout(function () {
      if (lastOver && link.contains(lastOver)) open(link, target);
    }, SHOW_DELAY);
  });

  document.addEventListener('mouseout', function (e) {
    const link = e.target.closest && e.target.closest('a[href]');
    if (link && !link.contains(e.relatedTarget)) clearTimeout(showTimer);
    if (!e.relatedTarget) { // pointer left the window
      lastOver = null;
      if (stack.length && !hideTimer) hideTimer = setTimeout(trim, HIDE_DELAY);
    }
  });

  function closeAll() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    hideTimer = null;
    closeFrom(0);
  }
  // A click outside the previews, or on any link, ends them.
  document.addEventListener('click', function (e) {
    if (levelOf(e.target) < 0 || (e.target.closest && e.target.closest('a[href]'))) closeAll();
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeAll(); });
  // Panning or zooming a canvas or drawing moves the link away from its preview.
  document.addEventListener('wheel', function (e) {
    if (stack.length && levelOf(e.target) < 0) closeAll();
  }, { passive: true });
  document.addEventListener('pointerdown', function (e) {
    if (stack.length && levelOf(e.target) < 0) closeAll();
  });
  // The previews are fixed to the screen; scrolling the page would leave them behind.
  document.addEventListener('scroll', function (e) {
    if (stack.length && !(e.target instanceof Node && e.target.closest && e.target.closest('.hover-preview'))) closeAll();
  }, true);
  window.addEventListener('resize', closeAll);
  window.addEventListener('pagehide', closeAll);
})();
