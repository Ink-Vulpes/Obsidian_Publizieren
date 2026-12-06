/* canvas.js — read-only viewer for Obsidian `.canvas` files, modelled on Obsidian:
   cards as HTML (Markdown, notes, images, links, groups), edges as SVG curves
   between card sides, scroll / drag to pan, Ctrl + scroll or pinch to zoom
   around the pointer. Card content comes pre-rendered from the server
   (src/routes/note.rs → render_canvas), with the reader's rights applied. */
(function () {
  const dataEl = document.getElementById('canvas-data');
  const viewport = document.getElementById('canvas-viewport');
  const world = document.getElementById('canvas-world');
  const status = document.getElementById('canvas-status');
  const zoomLabel = document.getElementById('canvas-zoom-level');
  if (!dataEl || !viewport || !world) return;

  let data;
  try {
    data = JSON.parse(dataEl.textContent || '{}');
  } catch (e) {
    status.textContent = 'Das Canvas konnte nicht gelesen werden.';
    return;
  }
  const nodes = Array.isArray(data.nodes) ? data.nodes : [];
  const edges = Array.isArray(data.edges) ? data.edges : [];
  if (data.error) {
    status.textContent = 'Das Canvas konnte nicht gelesen werden (ungültiges JSON).';
    return;
  }
  if (!nodes.length) {
    status.textContent = 'Dieses Canvas ist leer.';
    return;
  }
  status.remove();

  // Obsidian's preset colours 1–6; anything else must be a hex colour.
  const PRESETS = { '1': '#e93147', '2': '#ec7500', '3': '#e0ac00', '4': '#08b94e', '5': '#00bfbc', '6': '#7852ee' };
  function color(c) {
    if (!c) return null;
    if (PRESETS[c]) return PRESETS[c];
    return /^#[0-9a-f]{3,8}$/i.test(c) ? c : null;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  /** Same rule as the server's heading ids (src/parser/markdown.rs → slugify). */
  function slugify(text) {
    return String(text).toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, '-').split('-').filter(Boolean).join('-');
  }

  // ── Bounds ─────────────────────────────────────────────────────────────────
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  nodes.forEach(function (n) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + n.width);
    maxY = Math.max(maxY, n.y + n.height);
  });
  const MARGIN = 60; // room for labels above cards and for curves leaving the bounds

  // ── Cards ──────────────────────────────────────────────────────────────────
  function place(e, n) {
    e.style.left = n.x + 'px';
    e.style.top = n.y + 'px';
    e.style.width = n.width + 'px';
    e.style.height = n.height + 'px';
    const c = color(n.color);
    if (c) e.style.setProperty('--node-color', c);
  }

  function cardContent(n) {
    if (n.type === 'text') {
      return { body: el('div', 'canvas-node-content markdown-body', n.html || esc(n.text || '')) };
    }
    if (n.type === 'link') {
      let host = n.url || '';
      try { host = new URL(n.url).hostname; } catch (e) { /* keep raw */ }
      const safe = /^https?:\/\//i.test(n.url || '');
      const body = el('div', 'canvas-node-content canvas-link-card',
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>' +
        (safe
          ? '<a href="' + esc(n.url) + '" target="_blank" rel="noopener noreferrer"><strong>' + esc(host) + '</strong><span>' + esc(n.url) + '</span></a>'
          : '<span><strong>' + esc(host) + '</strong></span>'));
      return { body: body };
    }
    if (n.type === 'file') {
      const t = n.target || { kind: 'missing', name: n.file };
      if (t.kind === 'note') {
        return {
          label: '<a href="' + esc(t.href) + '">' + esc(t.title) + (n.subpath ? ' <span class="canvas-subpath">' + esc(n.subpath) + '</span>' : '') + '</a>',
          body: el('div', 'canvas-node-content markdown-body', t.html),
          subpath: n.subpath,
        };
      }
      if (t.kind === 'embed') {
        // Base or Excalidraw drawing, enhanced by bases.js / excalidraw-embed.js,
        // which base.html loads after this script.
        return {
          label: '<a href="' + esc(t.href) + '">' + esc(t.title) + '</a>',
          body: el('div', 'canvas-node-content canvas-embed canvas-embed-' + esc(t.noteKind), t.html),
        };
      }
      if (t.kind === 'image') {
        return { label: esc(t.name), body: el('div', 'canvas-node-image', '<img src="' + esc(t.src) + '" alt="' + esc(t.name) + '" loading="lazy" draggable="false">') };
      }
      if (t.kind === 'asset' || t.kind === 'link') {
        const title = t.kind === 'link' ? t.title : t.name;
        return {
          label: esc(title),
          body: el('div', 'canvas-node-content canvas-file-card', '<a href="' + esc(t.href) + '"' + (t.kind === 'asset' ? ' target="_blank" rel="noopener"' : '') + '>' + esc(title) + ' öffnen</a>'),
        };
      }
      return { label: esc(t.name || n.file || ''), body: el('div', 'canvas-node-content canvas-missing', 'Nicht verfügbar') };
    }
    return { body: el('div', 'canvas-node-content') };
  }

  const groupLayer = el('div', 'canvas-layer');
  const edgeLayer = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  edgeLayer.setAttribute('class', 'canvas-edges');
  const nodeLayer = el('div', 'canvas-layer');
  const labelLayer = el('div', 'canvas-layer');
  [groupLayer, edgeLayer, nodeLayer, labelLayer].forEach(function (l) { world.appendChild(l); });

  const KNOWN = { text: 1, file: 1, link: 1, group: 1 };
  const BG_STYLES = { cover: 1, ratio: 1, repeat: 1 };
  const byId = {};
  const scrollTargets = [];
  // Larger groups first, so nested groups sit on top of the group around them.
  const groups = nodes.filter(function (n) { return n.type === 'group'; })
    .sort(function (a, b) { return b.width * b.height - a.width * a.height; });
  groups.forEach(function (n) {
    const g = el('div', 'canvas-node canvas-group');
    place(g, n);
    if (n.backgroundUrl) {
      const bg = el('div', 'canvas-group-bg canvas-group-bg-' + (BG_STYLES[n.backgroundStyle] ? n.backgroundStyle : 'cover'));
      bg.style.backgroundImage = 'url("' + String(n.backgroundUrl).replace(/["\\\n]/g, '') + '")';
      g.appendChild(bg);
    }
    if (n.label) g.appendChild(el('div', 'canvas-group-label', esc(n.label)));
    groupLayer.appendChild(g);
  });
  nodes.forEach(function (n) {
    if (!KNOWN[n.type]) return; // newer node types Obsidian may add
    byId[n.id] = n;
    if (n.type === 'group') return; // drawn above
    const card = el('div', 'canvas-node canvas-node-' + n.type);
    place(card, n);
    const content = cardContent(n);
    if (content.label) card.appendChild(el('div', 'canvas-node-label', content.label));
    const box = el('div', 'canvas-node-box');
    box.appendChild(content.body);
    card.appendChild(box);
    nodeLayer.appendChild(card);
    if (content.subpath) scrollTargets.push({ body: content.body, subpath: content.subpath });
  });
  // Cards that point at a heading open scrolled to it.
  function scrollToSubpaths() {
    scrollTargets.forEach(function (t) {
      const heading = t.subpath.replace(/^#/, '');
      if (heading.charAt(0) === '^') return; // block references have no id here
      const target = t.body.querySelector('[id="' + slugify(heading) + '"]');
      if (target) t.body.scrollTop = target.offsetTop - t.body.offsetTop;
    });
  }
  scrollToSubpaths();
  // MathJax (base.html) typesets the page once at start-up, possibly before the
  // cards exist, so typeset them again once it is ready.
  window.addEventListener('load', function () {
    const mj = window.MathJax;
    if (!mj || !mj.startup || !mj.startup.promise || !mj.typesetPromise) return;
    mj.startup.promise
      .then(function () { return mj.typesetPromise([world]); })
      .then(scrollToSubpaths)
      .catch(function () { /* formulas stay as TeX source */ });
  });

  // ── Edges ──────────────────────────────────────────────────────────────────
  const SIDE_DIR = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };
  function anchor(n, side) {
    switch (side) {
      case 'top': return [n.x + n.width / 2, n.y];
      case 'bottom': return [n.x + n.width / 2, n.y + n.height];
      case 'left': return [n.x, n.y + n.height / 2];
      default: return [n.x + n.width, n.y + n.height / 2];
    }
  }
  /** Side facing the other card, when the canvas file does not say. */
  function autoSide(a, b) {
    const dx = (b.x + b.width / 2) - (a.x + a.width / 2);
    const dy = (b.y + b.height / 2) - (a.y + a.height / 2);
    if (Math.abs(dx) * a.height > Math.abs(dy) * a.width) return dx > 0 ? 'right' : 'left';
    return dy > 0 ? 'bottom' : 'top';
  }

  edgeLayer.setAttribute('width', (maxX - minX + 2 * MARGIN) + 'px');
  edgeLayer.setAttribute('height', (maxY - minY + 2 * MARGIN) + 'px');
  edgeLayer.style.left = (minX - MARGIN) + 'px';
  edgeLayer.style.top = (minY - MARGIN) + 'px';
  edgeLayer.setAttribute('viewBox', [minX - MARGIN, minY - MARGIN, maxX - minX + 2 * MARGIN, maxY - minY + 2 * MARGIN].join(' '));
  const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
  edgeLayer.appendChild(defs);
  const markers = {};
  function marker(c) {
    const key = c || 'default';
    if (markers[key]) return markers[key];
    const id = 'canvas-arrow-' + Object.keys(markers).length;
    const m = document.createElementNS('http://www.w3.org/2000/svg', 'marker');
    m.setAttribute('id', id);
    m.setAttribute('viewBox', '0 0 10 10');
    m.setAttribute('refX', '8');
    m.setAttribute('refY', '5');
    m.setAttribute('markerWidth', '7');
    m.setAttribute('markerHeight', '7');
    m.setAttribute('orient', 'auto-start-reverse');
    m.innerHTML = '<path d="M0,0 L10,5 L0,10 z" class="canvas-arrow"' + (c ? ' style="fill:' + c + '"' : '') + '/>';
    defs.appendChild(m);
    markers[key] = id;
    return id;
  }

  edges.forEach(function (e) {
    const a = byId[e.fromNode], b = byId[e.toNode];
    if (!a || !b) return;
    const fromSide = SIDE_DIR[e.fromSide] ? e.fromSide : autoSide(a, b);
    const toSide = SIDE_DIR[e.toSide] ? e.toSide : autoSide(b, a);
    const p1 = anchor(a, fromSide), p2 = anchor(b, toSide);
    const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    const k = Math.max(40, Math.min(160, dist / 2));
    const c1 = [p1[0] + SIDE_DIR[fromSide][0] * k, p1[1] + SIDE_DIR[fromSide][1] * k];
    const c2 = [p2[0] + SIDE_DIR[toSide][0] * k, p2[1] + SIDE_DIR[toSide][1] * k];
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', 'M' + p1 + ' C' + c1 + ' ' + c2 + ' ' + p2);
    path.setAttribute('class', 'canvas-edge');
    const c = color(e.color);
    if (c) path.style.stroke = c;
    // Obsidian defaults: no arrow at the start, an arrow at the end.
    if ((e.toEnd || 'arrow') === 'arrow') path.setAttribute('marker-end', 'url(#' + marker(c) + ')');
    if (e.fromEnd === 'arrow') path.setAttribute('marker-start', 'url(#' + marker(c) + ')');
    edgeLayer.appendChild(path);

    if (e.label) {
      // Midpoint of the cubic curve (t = 0.5).
      const mx = (p1[0] + 3 * c1[0] + 3 * c2[0] + p2[0]) / 8;
      const my = (p1[1] + 3 * c1[1] + 3 * c2[1] + p2[1]) / 8;
      const label = el('div', 'canvas-edge-label', esc(e.label));
      label.style.left = mx + 'px';
      label.style.top = my + 'px';
      if (c) label.style.setProperty('--node-color', c);
      labelLayer.appendChild(label);
    }
  });

  // ── Pan & zoom ─────────────────────────────────────────────────────────────
  const MIN_SCALE = 0.1, MAX_SCALE = 3;
  let scale = 1, tx = 0, ty = 0;

  function apply() {
    world.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')';
    // Dot grid moves with the canvas, like in Obsidian.
    let grid = 20 * scale;
    while (grid < 12) grid *= 2; // coarser dots when zoomed out
    viewport.style.backgroundSize = grid + 'px ' + grid + 'px';
    viewport.style.backgroundPosition = tx + 'px ' + ty + 'px';
    zoomLabel.textContent = Math.round(scale * 100) + ' %';
  }
  function zoomAt(factor, cx, cy) {
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor));
    tx = cx - (cx - tx) * (next / scale);
    ty = cy - (cy - ty) * (next / scale);
    scale = next;
    apply();
  }
  function fit() {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    const bw = maxX - minX + 2 * MARGIN, bh = maxY - minY + 2 * MARGIN;
    scale = Math.min(1, Math.max(MIN_SCALE, Math.min(w / bw, h / bh)));
    tx = (w - (maxX - minX) * scale) / 2 - minX * scale;
    ty = (h - (maxY - minY) * scale) / 2 - minY * scale;
    apply();
  }
  function center() {
    return [viewport.clientWidth / 2, viewport.clientHeight / 2];
  }

  /** True if a wheel event should scroll the card content instead of the canvas. */
  function cardScrolls(target, dy) {
    const content = target.closest && target.closest('.canvas-node-content');
    if (!content || content.scrollHeight <= content.clientHeight) return false;
    return dy < 0 ? content.scrollTop > 0 : content.scrollTop + content.clientHeight < content.scrollHeight - 1;
  }

  viewport.addEventListener('wheel', function (e) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const r = viewport.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
      return;
    }
    if (cardScrolls(e.target, e.deltaY)) return;
    e.preventDefault();
    tx -= e.deltaX;
    ty -= e.deltaY;
    apply();
  }, { passive: false });

  // Drag to pan (mouse, pen, one finger); two fingers pinch-zoom.
  const pointers = new Map();
  let moved = false, pinchDist = 0;
  viewport.addEventListener('pointerdown', function (e) {
    if (e.button !== 0) return;
    if (e.target.closest('input, select, textarea, button, [contenteditable]')) return; // e.g. controls of an embedded base
    if (e.target.closest('.canvas-node-content') && e.pointerType === 'mouse' && window.getSelection().toString()) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) moved = false;
    if (pointers.size === 2) {
      const p = Array.from(pointers.values());
      pinchDist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
    }
  });
  window.addEventListener('pointermove', function (e) {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
    if (!moved && Math.hypot(dx, dy) < 4) return; // still a click
    if (!moved) {
      moved = true;
      viewport.classList.add('is-panning');
      if (viewport.setPointerCapture) { try { viewport.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ } }
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const p = Array.from(pointers.values());
      const dist = Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y);
      const r = viewport.getBoundingClientRect();
      if (pinchDist) zoomAt(dist / pinchDist, (p[0].x + p[1].x) / 2 - r.left, (p[0].y + p[1].y) / 2 - r.top);
      pinchDist = dist;
      return;
    }
    tx += dx;
    ty += dy;
    apply();
  });
  function release(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (!pointers.size) viewport.classList.remove('is-panning');
  }
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  // A drag that started on a link must not open it.
  viewport.addEventListener('click', function (e) {
    if (moved) {
      e.preventDefault();
      e.stopPropagation();
      moved = false;
    }
  }, true);

  viewport.addEventListener('keydown', function (e) {
    if (e.target !== viewport) return;
    const step = 60;
    const c = center();
    switch (e.key) {
      case '+': case '=': zoomAt(1.2, c[0], c[1]); break;
      case '-': zoomAt(1 / 1.2, c[0], c[1]); break;
      case '0': fit(); break;
      case 'ArrowLeft': tx += step; apply(); break;
      case 'ArrowRight': tx -= step; apply(); break;
      case 'ArrowUp': ty += step; apply(); break;
      case 'ArrowDown': ty -= step; apply(); break;
      default: return;
    }
    e.preventDefault();
  });

  document.querySelectorAll('.canvas-controls [data-act]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      const c = center();
      if (btn.dataset.act === 'zoom-in') zoomAt(1.25, c[0], c[1]);
      else if (btn.dataset.act === 'zoom-out') zoomAt(1 / 1.25, c[0], c[1]);
      else fit();
    });
  });

  fit();
  // Re-fit once when the layout settles (fonts, sidebars) unless the reader moved.
  let touched = false;
  ['wheel', 'pointerdown', 'keydown'].forEach(function (t) { viewport.addEventListener(t, function () { touched = true; }, { once: true }); });
  window.addEventListener('load', function () { if (!touched) fit(); });
})();
