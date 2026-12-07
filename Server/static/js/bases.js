/* bases.js — interactive Obsidian-like views for `.base` files and ```base blocks.
   The server (src/parser/bases.rs) applies the base's own filters and the reader's
   rights and puts the result into `script.base-data`; everything here only works
   on that data: view switcher, sort, group, filter, search, columns, summaries,
   and the table / cards / list layouts. Changes are not saved (as in Obsidian
   before saving), the selected view is kept in the URL on base pages. */
(function () {
  const roots = document.querySelectorAll('.base-root');
  if (!roots.length) return;

  // ── Icons (Lucide, as in Obsidian) ─────────────────────────────────────────
  const svg = function (body) {
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
  };
  const ICON = {
    table: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>'),
    cards: svg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
    list: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
    chevron: svg('<path d="m6 9 6 6 6-6"/>'),
    sort: svg('<path d="m3 16 4 4 4-4M7 20V4M21 8l-4-4-4 4M17 4v16"/>'),
    filter: svg('<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>'),
    props: svg('<path d="M3 5h18M3 12h18M3 19h18"/><circle cx="8" cy="5" r="1.5" fill="currentColor"/><circle cx="15" cy="12" r="1.5" fill="currentColor"/><circle cx="10" cy="19" r="1.5" fill="currentColor"/>'),
    search: svg('<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>'),
    x: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    up: svg('<path d="m18 15-6-6-6 6"/>'),
    down: svg('<path d="m6 9 6 6 6-6"/>'),
    group: svg('<rect x="3" y="3" width="18" height="6" rx="1"/><rect x="3" y="13" width="18" height="8" rx="1"/>'),
    sigma: svg('<path d="M18 7V4H6l6 8-6 8h12v-3"/>'),
    eyeOff: svg('<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61M2 2l20 20"/>'),
    kind: {
      text: svg('<path d="M17 6H3M21 12H3M15.1 18H3"/>'),
      number: svg('<path d="M4 9h16M4 15h16M10 3 8 21M16 3l-2 18"/>'),
      date: svg('<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>'),
      bool: svg('<rect x="3" y="3" width="18" height="18" rx="2"/><path d="m9 12 2 2 4-4"/>'),
      list: svg('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
      tags: svg('<path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z"/><circle cx="7.5" cy="7.5" r=".5" fill="currentColor"/>'),
      link: svg('<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/>'),
      formula: svg('<path d="M9 17c2 0 2.8-1 2.8-2.8V10c0-2 1-3.3 3.2-3"/><path d="M9 11.2h5.7"/>'),
    },
  };

  const FILE_LABELS = {
    'file.name': T('b_name'), 'file.title': T('b_name'), 'file.link': T('b_name'), 'file.basename': T('b_name'),
    'file.path': T('b_path'), 'file.folder': T('b_folder'), 'file.ext': T('b_ext'), 'file.tags': T('b_tags'),
    'file.ctime': T('b_created'), 'file.mtime': T('b_modified'), 'file.links': T('b_links'),
  };
  const FILE_PROPS = ['file.name', 'file.path', 'file.folder', 'file.ext', 'file.tags', 'file.ctime', 'file.mtime', 'file.links'];

  const OPERATORS = [
    ['contains', T('b_op_contains')], ['not_contains', T('b_op_not_contains')], ['is', T('b_op_is')], ['is_not', T('b_op_is_not')],
    ['starts', T('b_op_starts')], ['ends', T('b_op_ends')], ['gt', T('b_op_gt')], ['lt', T('b_op_lt')],
    ['empty', T('b_op_empty')], ['not_empty', T('b_op_not_empty')],
  ];
  const SUMMARIES = {
    // Obsidian names (as written in .base files) → label, applicable kinds
    Sum: [T('b_sum'), ['number']], Average: [T('b_average'), ['number']], Median: [T('b_median'), ['number']],
    Min: [T('b_min'), ['number']], Max: [T('b_max'), ['number']], Range: [T('b_range'), ['number', 'date']],
    Stddev: [T('b_stddev'), ['number']], Earliest: [T('b_earliest'), ['date']], Latest: [T('b_latest'), ['date']],
    Checked: [T('b_checked'), ['bool']], Unchecked: [T('b_unchecked'), ['bool']],
    Empty: [T('b_empty'), null], Filled: [T('b_filled'), null], Unique: [T('b_unique'), null],
  };

  // ── Generic helpers ────────────────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function fold(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss');
  }
  function el(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }

  /** {t: ms, time: bool} for ISO / German dates, otherwise null. */
  function parseDate(s) {
    s = String(s).trim();
    let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/);
    if (m) {
      const iso = m[4] ? s.replace(' ', 'T') : s + 'T00:00:00';
      const d = new Date(iso);
      return isNaN(d) ? null : { t: d.getTime(), time: !!m[4] };
    }
    m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?: (\d{1,2}):(\d{2}))?$/);
    if (m) return { t: new Date(+m[3], m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)).getTime(), time: !!m[4] };
    return null;
  }
  function formatDate(t, withTime) {
    const d = new Date(t);
    const opts = { day: '2-digit', month: '2-digit', year: 'numeric' };
    if (withTime) { opts.hour = '2-digit'; opts.minute = '2-digit'; }
    return d.toLocaleString(window.__LANG__ || 'de', opts);
  }
  function formatNumber(n) {
    return Number.isInteger(n) ? n.toLocaleString(window.__LANG__ || 'de') : n.toLocaleString(window.__LANG__ || 'de', { maximumFractionDigits: 2 });
  }

  // ── One popover at a time ──────────────────────────────────────────────────
  let openPopover = null;
  function closePopover() {
    if (!openPopover) return;
    openPopover.el.remove();
    openPopover.anchor.setAttribute('aria-expanded', 'false');
    openPopover = null;
  }
  /** Opens `build(container)` under `anchor` (inside `host`); toggles when reopened. */
  function popover(anchor, host, build, cls) {
    const same = openPopover && openPopover.anchor === anchor;
    closePopover();
    if (same) return null;
    const box = el('div', 'base-popover' + (cls ? ' ' + cls : ''));
    host.appendChild(box);
    build(box);
    const hostRect = host.getBoundingClientRect();
    const r = anchor.getBoundingClientRect();
    box.style.top = (r.bottom - hostRect.top + 6) + 'px';
    const left = Math.min(r.left - hostRect.left, Math.max(0, hostRect.width - box.offsetWidth));
    box.style.left = Math.max(0, left) + 'px';
    anchor.setAttribute('aria-expanded', 'true');
    openPopover = { el: box, anchor: anchor };
    const first = box.querySelector('input, select, button');
    if (first && cls !== 'is-menu') first.focus();
    return box;
  }
  document.addEventListener('mousedown', function (e) {
    if (openPopover && !openPopover.el.contains(e.target) && !openPopover.anchor.contains(e.target)) closePopover();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && openPopover) {
      const anchor = openPopover.anchor;
      closePopover();
      anchor.focus();
    }
  });

  // ── A base ─────────────────────────────────────────────────────────────────
  function BaseView(root, isPage) {
    const data = JSON.parse(root.querySelector('script.base-data').textContent);
    const notes = data.notes;
    const views = data.views.length ? data.views : [{ type: 'table', rows: notes.map(function (_, i) { return i; }) }];
    const states = [];
    const cache = new Map();
    let viewIndex = 0;

    if (isPage) {
      const wanted = new URLSearchParams(location.search).get('view');
      const found = views.findIndex(function (v) { return v.name === wanted; });
      if (found !== -1) viewIndex = found;
    }

    // ── Property access ──────────────────────────────────────────────────────
    function findProp(props, key) {
      if (Object.prototype.hasOwnProperty.call(props, key)) return props[key];
      const lower = key.toLowerCase();
      for (const k in props) if (k.toLowerCase() === lower) return props[k];
      return null;
    }

    function label(id) {
      const props = data.properties || {};
      const lower = id.toLowerCase();
      if (props[id]) return props[id];
      if (props['note.' + id]) return props['note.' + id];
      if (lower.indexOf('note.') === 0 && props[id.slice(5)]) return props[id.slice(5)];
      if (FILE_LABELS[lower]) return FILE_LABELS[lower];
      if (lower.indexOf('note.') === 0) return id.slice(5);
      if (lower.indexOf('formula.') === 0) return id.slice(8);
      return id;
    }

    const EMPTY = { kind: 'empty', html: '', text: '', cmp: null };

    function listValue(items, html) {
      return { kind: 'list', items: items, html: html, text: items.join(', '), cmp: fold(items.join(', ')) };
    }

    /** Typed value of property `id` for a note: {kind, html, text, cmp}. */
    function value(note, id) {
      const key = note.__i + '\u0000' + id;
      if (cache.has(key)) return cache.get(key);
      const v = computeValue(note, id);
      cache.set(key, v);
      return v;
    }

    function computeValue(note, id) {
      const lower = id.toLowerCase();
      switch (lower) {
        case 'file.name': case 'file.title': case 'file.link': case 'file.basename':
          return { kind: 'link', html: '<a class="internal" href="' + esc(note.href) + '">' + esc(note.title) + '</a>', text: note.title, cmp: fold(note.title) };
        case 'file.path': return note.path ? { kind: 'text', html: esc(note.path), text: note.path, cmp: fold(note.path) } : EMPTY;
        case 'file.folder': return note.folder ? { kind: 'text', html: esc(note.folder), text: note.folder, cmp: fold(note.folder) } : EMPTY;
        case 'file.ext': return { kind: 'text', html: esc(note.ext), text: note.ext, cmp: fold(note.ext) };
        case 'file.tags': case 'tags': case 'note.tags':
          if (!note.tags.length) return EMPTY;
          return Object.assign(listValue(note.tags, note.tags.map(function (t) { return '<span class="tag">#' + esc(t) + '</span>'; }).join('')), { kind: 'tags' });
        case 'file.links':
          return note.links.length ? listValue(note.links, note.links.map(function (t) { return '<span class="base-pill">' + esc(t) + '</span>'; }).join('')) : EMPTY;
        case 'file.ctime': case 'file.mtime': {
          const t = lower === 'file.ctime' ? note.ctime : note.mtime;
          return t ? { kind: 'date', html: esc(formatDate(t, true)), text: formatDate(t, true), cmp: t } : EMPTY;
        }
      }
      if (lower.indexOf('formula.') === 0) return { kind: 'formula', html: '', text: '', cmp: null };
      const p = findProp(note.props, lower.indexOf('note.') === 0 ? id.slice(5) : id);
      if (!p || !String(p.v).trim()) return EMPTY;
      const v = String(p.v).trim();
      if (/^\[.*\]$/.test(v) && !/^\[\[[^\[\]]*\]\]$/.test(v)) {
        const items = v.slice(1, -1).split(',').map(function (s) { return s.trim().replace(/^["']|["']$/g, ''); }).filter(Boolean);
        return items.length ? listValue(items, p.h) : EMPTY;
      }
      if (/^(true|false)$/i.test(v)) {
        const on = v.toLowerCase() === 'true';
        return {
          kind: 'bool',
          html: '<span class="base-bool' + (on ? ' is-on' : '') + '" role="img" aria-label="' + (on ? T('b_yes') : T('b_no')) + '">' + (on ? svg('<path d="M20 6 9 17l-5-5"/>') : '') + '</span>',
          text: on ? T('b_yes') : T('b_no'),
          cmp: on ? 1 : 0,
        };
      }
      if (/^-?\d+(?:[.,]\d+)?$/.test(v)) {
        const n = parseFloat(v.replace(',', '.'));
        return { kind: 'number', html: esc(formatNumber(n)), text: v, cmp: n };
      }
      const d = parseDate(v);
      if (d) return { kind: 'date', html: esc(formatDate(d.t, d.time)), text: formatDate(d.t, d.time), cmp: d.t };
      return { kind: 'text', html: p.h, text: v, cmp: fold(v) };
    }

    /** Most specific kind shared by the non-empty values of a column. */
    function columnKind(id, rows) {
      const lower = id.toLowerCase();
      if (lower.indexOf('formula.') === 0) return 'formula';
      let kind = null;
      for (const n of rows) {
        const k = value(n, id).kind;
        if (k === 'empty') continue;
        if (kind === null) kind = k;
        else if (kind !== k) return 'text';
      }
      return kind || 'text';
    }

    function compare(a, b, desc) {
      const ea = a.cmp == null, eb = b.cmp == null;
      if (ea || eb) return ea === eb ? 0 : (ea ? 1 : -1); // empty values always last
      const o = typeof a.cmp === 'number' && typeof b.cmp === 'number'
        ? a.cmp - b.cmp
        : String(a.cmp).localeCompare(String(b.cmp), 'de', { numeric: true });
      return desc ? -o : o;
    }

    // ── View state (from the .base file, then changed by the reader) ─────────
    function defaultState(view) {
      const order = Array.isArray(view.order) && view.order.length
        ? view.order.slice()
        : ['file.name'].concat(Object.keys(data.properties || {}).filter(function (k) { return k.toLowerCase() !== 'file.name'; }));
      const sort = Array.isArray(view.sort) ? view.sort.filter(function (s) { return s && s.property; }).map(function (s) {
        return { prop: s.property, desc: String(s.direction || '').toUpperCase() === 'DESC' };
      }) : [];
      const group = view.groupBy && view.groupBy.property
        ? { prop: view.groupBy.property, desc: String(view.groupBy.direction || '').toUpperCase() === 'DESC' }
        : null;
      return {
        columns: order,
        sort: sort,
        group: group,
        filters: [],
        match: 'all',
        search: '',
        widths: Object.assign({}, view.columnSize || {}),
        summaries: Object.assign({}, view.summaries || {}),
      };
    }
    function state() {
      if (!states[viewIndex]) states[viewIndex] = defaultState(views[viewIndex]);
      return states[viewIndex];
    }

    /** Every property that occurs in this base, for menus. */
    function allProperties() {
      const seen = new Map();
      const add = function (id) { if (!seen.has(id.toLowerCase())) seen.set(id.toLowerCase(), id); };
      FILE_PROPS.forEach(add);
      Object.keys(data.properties || {}).forEach(add);
      views.forEach(function (v) { (v.order || []).forEach(add); });
      notes.forEach(function (n) { Object.keys(n.props).forEach(function (k) { if (k.toLowerCase() !== 'tags') add(k); }); });
      return Array.from(seen.values()).filter(function (id) { return id.toLowerCase().indexOf('formula.') !== 0; })
        .sort(function (a, b) {
          const fa = a.indexOf('file.') === 0, fb = b.indexOf('file.') === 0;
          return fa !== fb ? (fa ? -1 : 1) : label(a).localeCompare(label(b), 'de');
        });
    }

    // ── Pipeline: search → filters → sort → limit → groups ───────────────────
    function evalCondition(n, c) {
      const v = value(n, c.prop);
      const empty = v.kind === 'empty' || v.kind === 'formula';
      if (c.op === 'empty') return empty;
      if (c.op === 'not_empty') return !empty;
      if (!String(c.value || '').trim()) return true; // condition not filled in yet
      const needle = fold(c.value.trim());
      const hay = fold(v.text);
      switch (c.op) {
        case 'contains': return hay.indexOf(needle) !== -1;
        case 'not_contains': return hay.indexOf(needle) === -1;
        case 'is': return v.kind === 'list' || v.kind === 'tags' ? v.items.some(function (i) { return fold(i) === needle; }) : hay === needle;
        case 'is_not': return v.kind === 'list' || v.kind === 'tags' ? !v.items.some(function (i) { return fold(i) === needle; }) : hay !== needle;
        case 'starts': return hay.indexOf(needle) === 0;
        case 'ends': return hay.slice(-needle.length) === needle;
        case 'gt': case 'lt': {
          if (empty) return false;
          let other;
          if (v.kind === 'number') other = parseFloat(c.value.replace(',', '.'));
          else if (v.kind === 'date') { const d = parseDate(c.value); other = d && d.t; }
          const o = typeof other === 'number' && !isNaN(other) ? v.cmp - other : hay.localeCompare(needle, 'de', { numeric: true });
          return c.op === 'gt' ? o > 0 : o < 0;
        }
      }
      return true;
    }

    function computeRows() {
      const view = views[viewIndex];
      const st = state();
      let rows = view.rows.map(function (i) { return notes[i]; });
      const total = rows.length;
      if (st.search.trim()) {
        const q = fold(st.search.trim());
        rows = rows.filter(function (n) {
          if (fold(n.title).indexOf(q) !== -1 || fold(n.path).indexOf(q) !== -1) return true;
          if (n.tags.some(function (t) { return fold(t).indexOf(q) !== -1; })) return true;
          for (const k in n.props) if (fold(n.props[k].v).indexOf(q) !== -1) return true;
          return false;
        });
      }
      const conds = st.filters.filter(function (c) { return c.prop; });
      if (conds.length) {
        rows = rows.filter(function (n) {
          return st.match === 'any'
            ? conds.some(function (c) { return evalCondition(n, c); })
            : conds.every(function (c) { return evalCondition(n, c); });
        });
      }
      const sortRules = st.sort.length ? st.sort : [{ prop: 'file.name', desc: false }];
      rows.sort(function (a, b) {
        for (const r of sortRules) {
          const o = compare(value(a, r.prop), value(b, r.prop), r.desc);
          if (o) return o;
        }
        return compare(value(a, 'file.name'), value(b, 'file.name'), false);
      });
      const matched = rows.length;
      const limit = parseInt(view.limit, 10);
      if (limit > 0) rows = rows.slice(0, limit);

      let groups = null;
      if (st.group) {
        const byKey = new Map();
        rows.forEach(function (n) {
          const v = value(n, st.group.prop);
          const key = v.cmp == null ? '\u0000empty' : String(v.cmp);
          if (!byKey.has(key)) byKey.set(key, { value: v, rows: [] });
          byKey.get(key).rows.push(n);
        });
        groups = Array.from(byKey.values()).sort(function (a, b) { return compare(a.value, b.value, st.group.desc); });
      }
      return { rows: rows, groups: groups, total: total, matched: matched, limited: limit > 0 && matched > limit };
    }

    // ── Summaries ─────────────────────────────────────────────────────────────
    function summarize(fn, id, rows) {
      const vals = rows.map(function (n) { return value(n, id); });
      const filled = vals.filter(function (v) { return v.cmp != null; });
      const nums = filled.filter(function (v) { return typeof v.cmp === 'number'; }).map(function (v) { return v.cmp; });
      const kind = columnKind(id, rows);
      const sorted = nums.slice().sort(function (a, b) { return a - b; });
      const sum = nums.reduce(function (a, b) { return a + b; }, 0);
      switch (fn) {
        case 'Sum': return nums.length ? formatNumber(sum) : '–';
        case 'Average': return nums.length ? formatNumber(sum / nums.length) : '–';
        case 'Median': {
          if (!nums.length) return '–';
          const m = Math.floor(sorted.length / 2);
          return formatNumber(sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2);
        }
        case 'Min': return nums.length ? formatNumber(sorted[0]) : '–';
        case 'Max': return nums.length ? formatNumber(sorted[sorted.length - 1]) : '–';
        case 'Range':
          if (!nums.length) return '–';
          if (kind === 'date') return T('b_days', { n: formatNumber(Math.round((sorted[sorted.length - 1] - sorted[0]) / 86400000)) });
          return formatNumber(sorted[sorted.length - 1] - sorted[0]);
        case 'Stddev': {
          if (!nums.length) return '–';
          const avg = sum / nums.length;
          return formatNumber(Math.sqrt(nums.reduce(function (a, n) { return a + (n - avg) * (n - avg); }, 0) / nums.length));
        }
        case 'Earliest': return nums.length ? formatDate(sorted[0], false) : '–';
        case 'Latest': return nums.length ? formatDate(sorted[sorted.length - 1], false) : '–';
        case 'Checked': return String(vals.filter(function (v) { return v.kind === 'bool' && v.cmp === 1; }).length);
        case 'Unchecked': return String(vals.filter(function (v) { return v.kind === 'bool' && v.cmp === 0; }).length);
        case 'Empty': return String(vals.length - filled.length);
        case 'Filled': return String(filled.length);
        case 'Unique': return String(new Set(filled.map(function (v) { return String(v.cmp); })).size);
      }
      return '';
    }
    function summaryOptions(kind) {
      return Object.keys(SUMMARIES).filter(function (k) { return !SUMMARIES[k][1] || SUMMARIES[k][1].indexOf(kind) !== -1; });
    }

    // ── DOM skeleton ──────────────────────────────────────────────────────────
    root.classList.add('is-enhanced');
    const app = el('div', 'base-app');
    const toolbar = el('div', 'base-toolbar');
    const body = el('div', 'base-body');
    app.appendChild(toolbar);
    app.appendChild(body);
    root.appendChild(app);

    const viewBtn = el('button', 'base-tool base-view-btn');
    viewBtn.type = 'button';
    viewBtn.setAttribute('aria-haspopup', 'menu');
    const countEl = el('span', 'base-count');
    const actions = el('div', 'base-actions');
    const sortBtn = toolButton('sort', T('b_sort'));
    const filterBtn = toolButton('filter', T('b_filter'));
    const propsBtn = toolButton('props', T('b_properties'));
    const searchWrap = el('label', 'base-search', ICON.search);
    const searchInput = el('input');
    searchInput.type = 'search';
    searchInput.placeholder = T('b_search');
    searchInput.setAttribute('aria-label', T('b_search_label'));
    searchWrap.appendChild(searchInput);
    [sortBtn, filterBtn, propsBtn, searchWrap].forEach(function (b) { actions.appendChild(b); });
    [viewBtn, countEl, actions].forEach(function (b) { toolbar.appendChild(b); });

    function toolButton(icon, text) {
      const b = el('button', 'base-tool', ICON[icon] + '<span class="base-tool-label">' + text + '</span><span class="base-tool-badge" hidden></span>');
      b.type = 'button';
      b.title = text;
      b.setAttribute('aria-haspopup', 'dialog');
      return b;
    }
    function setBadge(btn, n) {
      const badge = btn.querySelector('.base-tool-badge');
      badge.hidden = !n;
      badge.textContent = n || '';
      btn.classList.toggle('is-active', !!n);
    }

    let searchTimer = null;
    searchInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () { state().search = searchInput.value; render(); }, 150);
    });

    // ── View switcher ─────────────────────────────────────────────────────────
    function viewType(v) { return v.type === 'cards' || v.type === 'list' ? v.type : 'table'; }
    function viewName(v, i) { return v.name || (i === 0 && views.length === 1 ? T('b_view') : T('b_view_n', { n: i + 1 })); }

    viewBtn.addEventListener('click', function () {
      popover(viewBtn, app, function (box) {
        box.setAttribute('role', 'menu');
        box.appendChild(el('div', 'base-pop-title', 'Ansichten'));
        views.forEach(function (v, i) {
          const item = el('button', 'base-menu-item' + (i === viewIndex ? ' is-current' : ''),
            ICON[viewType(v)] + '<span>' + esc(viewName(v, i)) + '</span>');
          item.type = 'button';
          item.setAttribute('role', 'menuitemradio');
          item.setAttribute('aria-checked', String(i === viewIndex));
          item.addEventListener('click', function () {
            viewIndex = i;
            closePopover();
            if (isPage) {
              const p = new URLSearchParams(location.search);
              if (i === 0) p.delete('view'); else p.set('view', v.name || '');
              history.replaceState(null, '', location.pathname + (p.toString() ? '?' + p : ''));
            }
            render();
          });
          box.appendChild(item);
        });
      }, 'is-menu');
    });

    // ── Shared bits for the popovers ──────────────────────────────────────────
    function propSelect(selected, withNone) {
      const s = el('select', 'base-select');
      if (withNone) s.appendChild(new Option(T('b_none'), ''));
      const props = allProperties();
      if (selected && !props.some(function (p) { return p.toLowerCase() === selected.toLowerCase(); })) props.unshift(selected);
      props.forEach(function (id) {
        const o = new Option(label(id), id);
        if (selected && id.toLowerCase() === selected.toLowerCase()) o.selected = true;
        s.appendChild(o);
      });
      return s;
    }
    function dirLabels(kind) {
      return {
        date: [T('b_dir_old_new'), T('b_dir_new_old')], number: ['1 → 9', '9 → 1'], bool: [T('dir_no_first'), T('dir_yes_first')],
      }[kind] || ['A → Z', 'Z → A'];
    }
    function dirSelect(prop, desc) {
      const s = el('select', 'base-select base-select-dir');
      const labels = dirLabels(columnKind(prop, views[viewIndex].rows.map(function (i) { return notes[i]; })));
      s.appendChild(new Option(labels[0], 'asc', false, !desc));
      s.appendChild(new Option(labels[1], 'desc', false, desc));
      return s;
    }
    function removeButton(onClick) {
      const b = el('button', 'base-icon-btn', ICON.x);
      b.type = 'button';
      b.title = T('remove_condition');
      b.setAttribute('aria-label', T('remove_condition'));
      b.addEventListener('click', onClick);
      return b;
    }
    function addButton(text, onClick) {
      const b = el('button', 'base-add', ICON.plus + '<span>' + text + '</span>');
      b.type = 'button';
      b.addEventListener('click', onClick);
      return b;
    }

    // ── Sort & group popover ──────────────────────────────────────────────────
    function buildSort(box) {
      const st = state();
      box.innerHTML = '';
      box.appendChild(el('div', 'base-pop-title', 'Sortieren'));
      st.sort.forEach(function (rule, i) {
        const row = el('div', 'base-pop-row');
        const prop = propSelect(rule.prop);
        const dir = dirSelect(rule.prop, rule.desc);
        prop.addEventListener('change', function () { rule.prop = prop.value; render(); buildSort(box); });
        dir.addEventListener('change', function () { rule.desc = dir.value === 'desc'; render(); });
        row.appendChild(prop);
        row.appendChild(dir);
        row.appendChild(removeButton(function () { st.sort.splice(i, 1); render(); buildSort(box); }));
        box.appendChild(row);
      });
      if (!st.sort.length) box.appendChild(el('div', 'base-pop-hint', esc(T('b_sort_hint'))));
      box.appendChild(addButton(T('b_add_sort'), function () {
        st.sort.push({ prop: 'file.name', desc: false });
        render();
        buildSort(box);
      }));

      box.appendChild(el('div', 'base-pop-title', esc(T('b_group_by'))));
      const row = el('div', 'base-pop-row');
      const prop = propSelect(st.group && st.group.prop, true);
      prop.addEventListener('change', function () {
        st.group = prop.value ? { prop: prop.value, desc: st.group ? st.group.desc : false } : null;
        render();
        buildSort(box);
      });
      row.appendChild(prop);
      if (st.group) {
        const dir = dirSelect(st.group.prop, st.group.desc);
        dir.addEventListener('change', function () { st.group.desc = dir.value === 'desc'; render(); });
        row.appendChild(dir);
      }
      box.appendChild(row);
      box.appendChild(resetLink(box, buildSort));
    }
    function resetLink(box, rebuild) {
      const b = el('button', 'base-reset', esc(T('b_reset')));
      b.type = 'button';
      b.addEventListener('click', function () {
        const keepSearch = state().search;
        states[viewIndex] = defaultState(views[viewIndex]);
        states[viewIndex].search = keepSearch;
        render();
        rebuild(box);
      });
      return b;
    }
    sortBtn.addEventListener('click', function () { popover(sortBtn, app, buildSort, 'base-pop-sort'); });

    // ── Filter popover ────────────────────────────────────────────────────────
    function buildFilter(box) {
      const st = state();
      box.innerHTML = '';
      const head = el('div', 'base-pop-title base-pop-title-row');
      head.appendChild(el('span', '', 'Filter'));
      const match = el('select', 'base-select base-select-match');
      match.appendChild(new Option(T('b_all_conditions'), 'all', false, st.match === 'all'));
      match.appendChild(new Option(T('b_any_condition'), 'any', false, st.match === 'any'));
      match.setAttribute('aria-label', T('b_match_label'));
      match.addEventListener('change', function () { st.match = match.value; render(); });
      head.appendChild(match);
      box.appendChild(head);

      let timer = null;
      st.filters.forEach(function (c, i) {
        const row = el('div', 'base-pop-row base-filter-row');
        const prop = propSelect(c.prop);
        const op = el('select', 'base-select');
        OPERATORS.forEach(function (o) { op.appendChild(new Option(o[1], o[0], false, o[0] === c.op)); });
        const input = el('input', 'base-input');
        input.type = 'text';
        input.placeholder = T('b_value');
        input.value = c.value || '';
        input.hidden = c.op === 'empty' || c.op === 'not_empty';
        prop.addEventListener('change', function () { c.prop = prop.value; render(); });
        op.addEventListener('change', function () { c.op = op.value; input.hidden = c.op === 'empty' || c.op === 'not_empty'; render(); });
        input.addEventListener('input', function () {
          c.value = input.value;
          clearTimeout(timer);
          timer = setTimeout(render, 200);
        });
        row.appendChild(prop);
        row.appendChild(op);
        row.appendChild(input);
        row.appendChild(removeButton(function () { st.filters.splice(i, 1); render(); buildFilter(box); }));
        box.appendChild(row);
      });
      if (!st.filters.length) box.appendChild(el('div', 'base-pop-hint', esc(T('b_filter_hint'))));
      box.appendChild(addButton(T('b_add_filter'), function () {
        st.filters.push({ prop: 'file.name', op: 'contains', value: '' });
        buildFilter(box);
        const inputs = box.querySelectorAll('.base-filter-row .base-input');
        if (inputs.length) inputs[inputs.length - 1].focus();
      }));
    }
    filterBtn.addEventListener('click', function () { popover(filterBtn, app, buildFilter, 'base-pop-filter'); });

    // ── Properties popover ────────────────────────────────────────────────────
    function buildProps(box) {
      const st = state();
      box.innerHTML = '';
      const search = el('input', 'base-input base-props-search');
      search.type = 'search';
      search.placeholder = T('b_prop_search');
      search.setAttribute('aria-label', T('b_prop_search_label'));
      box.appendChild(search);
      const list = el('div', 'base-props-list');
      box.appendChild(list);

      function fill() {
        list.innerHTML = '';
        const q = fold(search.value.trim());
        const shown = st.columns.slice();
        const rest = allProperties().filter(function (id) {
          return !shown.some(function (c) { return c.toLowerCase() === id.toLowerCase(); });
        });
        shown.concat(rest).forEach(function (id) {
          if (q && fold(label(id)).indexOf(q) === -1 && fold(id).indexOf(q) === -1) return;
          const on = shown.indexOf(id) !== -1;
          const row = el('label', 'base-prop-toggle');
          const box2 = el('input');
          box2.type = 'checkbox';
          box2.checked = on;
          box2.addEventListener('change', function () {
            if (box2.checked) st.columns.push(id);
            else st.columns = st.columns.filter(function (c) { return c !== id; });
            render();
            fill();
          });
          row.appendChild(box2);
          row.appendChild(el('span', 'base-prop-kind', ICON.kind[columnKind(id, views[viewIndex].rows.map(function (i) { return notes[i]; }))] || ICON.kind.text));
          row.appendChild(el('span', 'base-prop-name', esc(label(id))));
          if (label(id) !== id) row.appendChild(el('small', 'base-prop-id', esc(id)));
          list.appendChild(row);
        });
        if (!list.children.length) list.appendChild(el('div', 'base-pop-hint', esc(T('b_no_prop'))));
      }
      search.addEventListener('input', fill);
      fill();
    }
    propsBtn.addEventListener('click', function () { popover(propsBtn, app, buildProps, 'base-pop-props'); });

    // ── Column header menu (as in Obsidian) ───────────────────────────────────
    function headerMenu(th, id, kind) {
      const st = state();
      popover(th.querySelector('.base-th'), app, function (box) {
        box.setAttribute('role', 'menu');
        const labels = dirLabels(kind);
        const item = function (icon, text, onClick, current) {
          const b = el('button', 'base-menu-item' + (current ? ' is-current' : ''), icon + '<span>' + esc(text) + '</span>');
          b.type = 'button';
          b.setAttribute('role', 'menuitem');
          b.addEventListener('click', function () { closePopover(); onClick(); });
          box.appendChild(b);
        };
        const sortedHere = st.sort.length === 1 && st.sort[0].prop === id ? st.sort[0] : null;
        item(ICON.up, T('b_sort_by', { dir: labels[0] }), function () { st.sort = [{ prop: id, desc: false }]; render(); }, sortedHere && !sortedHere.desc);
        item(ICON.down, T('b_sort_by', { dir: labels[1] }), function () { st.sort = [{ prop: id, desc: true }]; render(); }, sortedHere && sortedHere.desc);
        if (st.group && st.group.prop === id) item(ICON.group, T('b_ungroup'), function () { st.group = null; render(); });
        else item(ICON.group, T('b_group_here'), function () { st.group = { prop: id, desc: false }; render(); });
        box.appendChild(el('div', 'base-pop-title', esc(T('b_summary'))));
        const select = el('select', 'base-select');
        select.setAttribute('aria-label', T('b_summary_for', { prop: label(id) }));
        select.appendChild(new Option(T('b_none'), ''));
        summaryOptions(kind).forEach(function (k) { select.appendChild(new Option(SUMMARIES[k][0], k, false, st.summaries[id] === k)); });
        select.addEventListener('change', function () {
          if (select.value) st.summaries[id] = select.value; else delete st.summaries[id];
          closePopover();
          render();
        });
        const wrap = el('div', 'base-pop-row');
        wrap.appendChild(select);
        box.appendChild(wrap);
        const sep = el('div', 'base-menu-sep');
        box.appendChild(sep);
        item(ICON.eyeOff, T('b_hide_column'), function () {
          st.columns = st.columns.filter(function (c) { return c !== id; });
          render();
        });
      }, 'is-menu');
    }

    // ── Rendering ─────────────────────────────────────────────────────────────
    function render() {
      const view = views[viewIndex];
      const st = state();
      const res = computeRows();
      const type = viewType(view);

      viewBtn.innerHTML = ICON[type] + '<span>' + esc(viewName(view, viewIndex)) + '</span>' + ICON.chevron;
      viewBtn.title = views.length > 1 ? T('b_switch_view') : T('b_view');
      let count = res.matched + (res.matched === 1 ? ' Ergebnis' : ' Ergebnisse');
      if (res.limited) count = T('b_limited', { shown: res.rows.length, matched: res.matched });
      countEl.textContent = count;
      countEl.title = res.matched !== res.total ? T('b_count_title', { total: res.total, matched: res.matched }) : '';
      setBadge(sortBtn, st.sort.length + (st.group ? 1 : 0));
      setBadge(filterBtn, st.filters.filter(function (c) { return c.prop; }).length);
      if (searchInput.value !== st.search) searchInput.value = st.search;

      body.innerHTML = '';
      if (view.type && ['table', 'cards', 'list'].indexOf(view.type) === -1) {
        body.appendChild(el('div', 'base-note', esc(T('b_as_table', { type: view.type }))));
      }
      if (!res.rows.length) {
        body.appendChild(el('div', 'base-empty', esc(res.total ? T('b_no_match') : T('b_no_results'))));
        return;
      }
      const columns = st.columns.length ? st.columns : ['file.name'];
      if (type === 'cards') renderCards(view, st, res, columns);
      else if (type === 'list') renderList(st, res, columns);
      else renderTable(st, res, columns);
    }

    function groupHeading(group, colspan) {
      const v = group.value;
      const text = v.cmp == null ? '<span class="base-group-empty">' + esc(T('b_group_empty')) + '</span>' : (v.kind === 'bool' ? esc(v.text) : (v.html || esc(v.text)));
      const inner = '<span class="base-group-label">' + text + '</span><span class="base-group-count">' + group.rows.length + '</span>';
      if (colspan) return '<tr class="base-group-row"><td colspan="' + colspan + '">' + inner + '</td></tr>';
      return '<div class="base-group-heading">' + inner + '</div>';
    }

    function renderTable(st, res, columns) {
      const kinds = {};
      columns.forEach(function (id) { kinds[id] = columnKind(id, res.rows); });
      const widthOf = function (id) {
        const w = parseInt(st.widths[id], 10);
        return w > 40 ? w : (id.toLowerCase() === 'file.name' ? 240 : 170);
      };
      const wrap = el('div', 'base-table-scroll');
      const table = el('table', 'base-table');
      table.style.width = columns.reduce(function (a, id) { return a + widthOf(id); }, 0) + 'px';
      let html = '<colgroup>' + columns.map(function (id) { return '<col style="width:' + widthOf(id) + 'px">'; }).join('') + '</colgroup><thead><tr>';
      columns.forEach(function (id) {
        const rule = st.sort.find(function (r) { return r.prop === id; });
        const arrow = rule ? '<span class="base-sort-arrow" title="' + esc(T('b_sorted')) + '">' + (rule.desc ? ICON.down : ICON.up) + '</span>' : '';
        html += '<th data-prop="' + esc(id) + '" scope="col"><button type="button" class="base-th" aria-haspopup="menu">' +
          '<span class="base-th-icon">' + (ICON.kind[kinds[id]] || ICON.kind.text) + '</span>' +
          '<span class="base-th-label">' + esc(label(id)) + '</span>' + arrow + '</button>' +
          '<span class="base-col-resize" aria-hidden="true"></span></th>';
      });
      html += '</tr></thead><tbody>';
      const rowHtml = function (n) {
        return '<tr>' + columns.map(function (id) {
          const v = value(n, id);
          const title = kinds[id] === 'formula' ? ' title="' + esc(T('b_formula')) + '"' : '';
          return '<td class="base-cell base-kind-' + v.kind + '"' + title + '>' + v.html + '</td>';
        }).join('') + '</tr>';
      };
      if (res.groups) res.groups.forEach(function (g) { html += groupHeading(g, columns.length) + g.rows.map(rowHtml).join(''); });
      else html += res.rows.map(rowHtml).join('');
      html += '</tbody>';
      const summarized = columns.filter(function (id) { return st.summaries[id]; });
      if (summarized.length) {
        html += '<tfoot><tr>' + columns.map(function (id) {
          const fn = st.summaries[id];
          if (!fn) return '<td></td>';
          return '<td><span class="base-sum-label">' + esc((SUMMARIES[fn] || [fn])[0]) + '</span> <span class="base-sum-value">' + esc(summarize(fn, id, res.rows)) + '</span></td>';
        }).join('') + '</tr></tfoot>';
      }
      table.innerHTML = html;
      wrap.appendChild(table);
      body.appendChild(wrap);

      table.querySelectorAll('th').forEach(function (th, i) {
        const id = columns[i];
        th.querySelector('.base-th').addEventListener('click', function () { headerMenu(th, id, kinds[id]); });
        attachResize(th.querySelector('.base-col-resize'), table, i, id, st);
      });
    }

    function attachResize(handle, table, index, id, st) {
      handle.addEventListener('mousedown', function (e) {
        e.preventDefault();
        const col = table.querySelectorAll('col')[index];
        const startX = e.clientX;
        const startW = col.getBoundingClientRect().width || parseInt(col.style.width, 10);
        const tableW = table.getBoundingClientRect().width;
        document.body.classList.add('base-resizing');
        function move(ev) {
          const w = Math.max(60, Math.round(startW + ev.clientX - startX));
          col.style.width = w + 'px';
          table.style.width = (tableW - startW + w) + 'px';
          st.widths[id] = w;
        }
        function up() {
          document.removeEventListener('mousemove', move);
          document.removeEventListener('mouseup', up);
          document.body.classList.remove('base-resizing');
        }
        document.addEventListener('mousemove', move);
        document.addEventListener('mouseup', up);
      });
    }

    function renderCards(view, st, res, columns) {
      const size = Math.max(140, parseInt(view.cardSize, 10) || 220);
      const ratio = parseFloat(view.imageAspectRatio) > 0 ? parseFloat(view.imageAspectRatio) : 0.6;
      const fit = view.imageFit === 'contain' ? 'contain' : 'cover';
      const props = columns.filter(function (id) { return ['file.name', 'file.title', 'file.link', 'file.basename'].indexOf(id.toLowerCase()) === -1; });
      const card = function (n) {
        let html = '<article class="base-card">';
        if (view.image) {
          const url = view.images && view.images[String(n.__i)];
          html += '<a class="base-card-cover" href="' + esc(n.href) + '" tabindex="-1" style="padding-top:' + (ratio * 100) + '%">' +
            (url ? '<img src="' + esc(url) + '" alt="" loading="lazy" style="object-fit:' + fit + '">' : '') + '</a>';
        }
        html += '<div class="base-card-body"><a class="base-card-title internal" href="' + esc(n.href) + '">' + esc(n.title) + '</a>';
        const rows = props.map(function (id) {
          const v = value(n, id);
          if (v.kind === 'empty' || v.kind === 'formula') return '';
          return '<div class="base-card-prop"><dt>' + esc(label(id)) + '</dt><dd class="base-cell base-kind-' + v.kind + '">' + v.html + '</dd></div>';
        }).join('');
        if (rows) html += '<dl class="base-card-props">' + rows + '</dl>';
        return html + '</div></article>';
      };
      const grid = function (rows) { return '<div class="base-cards" style="--base-card-size:' + size + 'px">' + rows.map(card).join('') + '</div>'; };
      const wrap = el('div', 'base-cards-wrap');
      wrap.innerHTML = res.groups
        ? res.groups.map(function (g) { return groupHeading(g) + grid(g.rows); }).join('')
        : grid(res.rows);
      body.appendChild(wrap);
    }

    function renderList(st, res, columns) {
      const props = columns.filter(function (id) { return ['file.name', 'file.title', 'file.link', 'file.basename'].indexOf(id.toLowerCase()) === -1; });
      const item = function (n) {
        const parts = props.map(function (id) {
          const v = value(n, id);
          if (v.kind === 'empty' || v.kind === 'formula') return '';
          return '<span class="base-list-prop base-cell base-kind-' + v.kind + '" title="' + esc(label(id)) + '">' + v.html + '</span>';
        }).filter(Boolean).join('');
        return '<li><a class="internal" href="' + esc(n.href) + '">' + esc(n.title) + '</a>' + (parts ? '<span class="base-list-props">' + parts + '</span>' : '') + '</li>';
      };
      const list = function (rows) { return '<ul class="base-list">' + rows.map(item).join('') + '</ul>'; };
      const wrap = el('div', 'base-list-wrap');
      wrap.innerHTML = res.groups ? res.groups.map(function (g) { return groupHeading(g) + list(g.rows); }).join('') : list(res.rows);
      body.appendChild(wrap);
    }

    notes.forEach(function (n, i) { n.__i = i; });
    render();
  }

  roots.forEach(function (root) {
    try {
      BaseView(root, !!root.closest('.bases-page') && roots.length === 1);
    } catch (e) {
      console.error('Base konnte nicht dargestellt werden', e);
      root.classList.remove('is-enhanced'); // fall back to the static table
      root.querySelectorAll('.base-app').forEach(function (a) { a.remove(); });
    }
  });
})();
