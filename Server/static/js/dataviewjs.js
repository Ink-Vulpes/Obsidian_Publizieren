/* dataviewjs.js — runs ```dataviewjs blocks in the browser with a Dataview-compatible `dv` API.

   The server renders each block as <div class="dataviewjs" data-source="slug"> with the code in a
   hidden <pre>. Page data comes from /api/dataview/pages, which lists only notes the reader may
   see. Dates and durations are Luxon objects, like in Obsidian.

   Supported: dv.pages / pagePaths / page / current, DataArray (where, sort, groupBy, map, …, and
   swizzling like dv.pages().file.name), dv.table / list / taskList / paragraph / span / header /
   el, dv.markdownTable / markdownList / markdownTaskList, dv.fileLink / sectionLink / blockLink,
   dv.date / duration / parse / compare / equal / array / isArray, dv.view (scripts from the
   vault), dv.container and this.container. For scripts written for Obsidian there are its element
   helpers (el.createDiv / createEl / createSpan / empty / addClass / setText …) and a small `app`
   with app.workspace.openLinkText. Not available: the rest of the Obsidian API, dv.io,
   dv.execute / executeJs, and checking off tasks. */
(function () {
  'use strict';

  const blocks = Array.from(document.querySelectorAll('.dataviewjs'));
  if (!blocks.length) return;

  const LUXON_SRC = 'https://cdn.jsdelivr.net/npm/luxon@3.5.0/build/global/luxon.min.js';
  const LANG = window.__LANG__ || document.documentElement.lang || 'de';
  const tr = (key, vars) => (typeof window.T === 'function' ? window.T(key, vars) : key);
  const IMAGE_EXT = /\.(png|jpe?g|gif|svg|webp|avif|bmp)$/i;
  const FENCE_RE = /^\s*(?:`{3,}|~{3,})/m;

  let luxon = null;

  // ── Loading ────────────────────────────────────────────────────────────────
  function loadLuxon() {
    if (window.luxon) return Promise.resolve(window.luxon);
    return new Promise(function (resolve, reject) {
      const s = document.createElement('script');
      s.src = LUXON_SRC;
      s.onload = function () { resolve(window.luxon); };
      s.onerror = function () { reject(new Error(tr('dvjs_luxon_failed'))); };
      document.head.appendChild(s);
    });
  }

  async function loadIndex() {
    const [res, lx] = await Promise.all([
      fetch('/api/dataview/pages', { credentials: 'same-origin', headers: { Accept: 'application/json' } }),
      loadLuxon(),
    ]);
    if (!res.ok) throw new Error(tr('dvjs_index_failed', { status: res.status }));
    luxon = lx;
    return buildIndex((await res.json()).pages || []);
  }

  // ── Values: links, dates, comparison ────────────────────────────────────────
  class Link {
    constructor(path, display, embed, subpath, type) {
      this.path = path;
      this.display = display || undefined;
      this.embed = !!embed;
      this.subpath = subpath || undefined;
      this.type = type || (subpath ? (subpath.startsWith('^') ? 'block' : 'header') : 'file');
    }
    static file(path, embed, display) { return new Link(path, display, embed); }
    static header(path, header, embed, display) { return new Link(path, display, embed, header, 'header'); }
    static block(path, block, embed, display) { return new Link(path, display, embed, '^' + String(block).replace(/^\^/, ''), 'block'); }
    withDisplay(display) { return new Link(this.path, display, this.embed, this.subpath, this.type); }
    withHeader(header) { return new Link(this.path, this.display, this.embed, header, 'header'); }
    toFile() { return new Link(this.path, this.display, this.embed); }
    toEmbed() { return new Link(this.path, this.display, true, this.subpath, this.type); }
    fromEmbed() { return new Link(this.path, this.display, false, this.subpath, this.type); }
    fileName() { return baseName(this.path); }
    obsidianLink() {
      const target = this.path.replace(/\.md$/i, '') + (this.subpath ? '#' + this.subpath : '');
      return (this.embed ? '!' : '') + '[[' + target + (this.display ? '|' + this.display : '') + ']]';
    }
    markdown() { return this.obsidianLink(); }
    toString() { return this.markdown(); }
    equals(other) { return other instanceof Link && other.path === this.path && other.subpath === this.subpath; }
  }

  function baseName(path) {
    const file = String(path).split('/').pop();
    return file.replace(/\.md$/i, '');
  }

  function isDateTime(v) { return !!(luxon && v instanceof luxon.DateTime); }
  function isDuration(v) { return !!(luxon && v instanceof luxon.Duration); }

  const LINK_RE = /^(!)?\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

  /** Strings that look like links or dates become Link / DateTime; inline fields also get numbers. */
  function parseValue(v, inline) {
    if (v == null) return v;
    if (Array.isArray(v)) return v.map(function (x) { return parseValue(x, inline); });
    if (typeof v === 'object') {
      const out = {};
      Object.keys(v).forEach(function (k) { out[k] = parseValue(v[k], inline); });
      return out;
    }
    if (typeof v !== 'string') return v;
    const s = v.trim();
    const link = LINK_RE.exec(s);
    if (link) return makeLink(link[2], link[3], link[4], !!link[1]);
    if (DATE_RE.test(s)) {
      const d = luxon.DateTime.fromISO(s.replace(' ', 'T'));
      if (d.isValid) return d;
    }
    if (inline) {
      if (/^-?\d+(?:\.\d+)?$/.test(s)) return Number(s);
      if (/^(true|false)$/i.test(s)) return s.toLowerCase() === 'true';
      if (/^".*"$/.test(s)) return s.slice(1, -1);
    }
    return v;
  }

  function makeLink(target, sub, display, embed) {
    const page = resolvePage(target || '');
    const path = page ? page.file.path : (target || '');
    const subpath = sub ? sub.slice(1) : undefined;
    return new Link(path, display, embed, subpath && sub[0] === '^' ? '^' + subpath : subpath);
  }

  function typeOrder(v) {
    if (v == null) return 0;
    if (typeof v === 'boolean') return 1;
    if (typeof v === 'number') return 2;
    if (isDuration(v)) return 3;
    if (isDateTime(v)) return 4;
    if (typeof v === 'string') return 5;
    if (v instanceof Link) return 6;
    if (Array.isArray(v) || isDataArray(v)) return 7;
    return 8;
  }

  /** Dataview ordering: null < boolean < number < duration < date < text < link < list < object. */
  function compare(a, b) {
    const ta = typeOrder(a), tb = typeOrder(b);
    if (ta !== tb) return ta - tb;
    switch (ta) {
      case 0: return 0;
      case 1: case 2: return a < b ? -1 : a > b ? 1 : 0;
      case 3: case 4: return a.toMillis() - b.toMillis();
      case 5: return a.localeCompare(b, LANG, { numeric: true, sensitivity: 'base' });
      case 6: return compare(a.display || a.fileName(), b.display || b.fileName()) || compare(a.path, b.path);
      case 7: {
        const xa = toArray(a), xb = toArray(b);
        for (let i = 0; i < Math.min(xa.length, xb.length); i++) {
          const c = compare(xa[i], xb[i]);
          if (c) return c;
        }
        return xa.length - xb.length;
      }
      default: return compare(JSON.stringify(a), JSON.stringify(b));
    }
  }

  function equal(a, b) { return compare(a, b) === 0; }
  function toArray(v) { return isDataArray(v) ? v.array() : Array.isArray(v) ? v : [v]; }

  // ── DataArray ──────────────────────────────────────────────────────────────
  const DA = Symbol('DataArray');
  function isDataArray(v) { return !!(v && v[DA]); }

  function keyFn(key) {
    if (typeof key === 'function') return key;
    if (key == null) return function (x) { return x; };
    return function (x) { return x == null ? undefined : x[key]; };
  }

  function wrap(values) {
    const arr = Array.from(values || []);
    const api = {
      [DA]: true,
      values: arr,
      get length() { return arr.length; },
      array: function () { return arr.slice(); },
      where: function (pred) { return wrap(arr.filter(pred)); },
      filter: function (pred) { return wrap(arr.filter(pred)); },
      map: function (f) { return wrap(arr.map(f)); },
      flatMap: function (f) { return wrap(arr.flatMap(function (x, i) { return toArray(f(x, i)); })); },
      mutate: function (f) { arr.forEach(f); return proxy; },
      limit: function (n) { return wrap(arr.slice(0, n)); },
      slice: function (s, e) { return wrap(arr.slice(s, e)); },
      concat: function (other) { return wrap(arr.concat(toArray(other))); },
      indexOf: function (v, from) { return arr.findIndex(function (x, i) { return i >= (from || 0) && equal(x, v); }); },
      find: function (pred) { return arr.find(pred); },
      findIndex: function (pred) { return arr.findIndex(pred); },
      includes: function (v) { return arr.some(function (x) { return equal(x, v); }); },
      join: function (sep) { return arr.map(valueText).join(sep == null ? ', ' : sep); },
      first: function () { return arr[0]; },
      last: function () { return arr[arr.length - 1]; },
      every: function (f) { return arr.every(f); },
      some: function (f) { return arr.some(f); },
      none: function (f) { return !arr.some(f); },
      forEach: function (f) { arr.forEach(f); },
      reduce: function (f, init) { return arguments.length > 1 ? arr.reduce(f, init) : arr.reduce(f); },
      sum: function () { return arr.reduce(function (a, b) { return a + (Number(b) || 0); }, 0); },
      avg: function () { return arr.length ? api.sum() / arr.length : null; },
      min: function () { return arr.length ? arr.reduce(function (a, b) { return compare(a, b) <= 0 ? a : b; }) : null; },
      max: function () { return arr.length ? arr.reduce(function (a, b) { return compare(a, b) >= 0 ? a : b; }) : null; },
      sort: function (key, direction, comparator) {
        const f = keyFn(key);
        const cmp = comparator || compare;
        const dir = direction === 'desc' ? -1 : 1;
        return wrap(arr.slice().sort(function (a, b) { return dir * cmp(f(a), f(b)); }));
      },
      sortInPlace: function (key, direction, comparator) {
        const sorted = api.sort(key, direction, comparator).array();
        arr.splice(0, arr.length, ...sorted);
        return proxy;
      },
      groupBy: function (key, comparator) {
        const f = keyFn(key);
        const cmp = comparator || compare;
        const groups = [];
        arr.slice().sort(function (a, b) { return cmp(f(a), f(b)); }).forEach(function (x) {
          const k = f(x);
          const last = groups[groups.length - 1];
          if (last && cmp(last.key, k) === 0) last.rows.values.push(x);
          else groups.push({ key: k, rows: wrap([x]) });
        });
        return wrap(groups);
      },
      groupIn: function (key, comparator) {
        return api.map(function (g) {
          return g && isDataArray(g.rows) ? { key: g.key, rows: g.rows.groupBy(key, comparator) } : g;
        });
      },
      distinct: function (key, comparator) {
        const f = keyFn(key);
        const cmp = comparator || compare;
        const out = [];
        arr.forEach(function (x) {
          if (!out.some(function (y) { return cmp(f(x), f(y)) === 0; })) out.push(x);
        });
        return wrap(out);
      },
      to: function (key) {
        const out = [];
        arr.forEach(function (x) {
          if (x == null) return;
          const v = x[key];
          if (v == null) return;
          if (isDataArray(v) || Array.isArray(v)) out.push.apply(out, toArray(v));
          else out.push(v);
        });
        return wrap(out);
      },
      into: function (key) {
        const out = [];
        arr.forEach(function (x) {
          const v = x == null ? undefined : x[key];
          if (v == null) return;
          if (isDataArray(v) || Array.isArray(v)) out.push.apply(out, toArray(v));
          else out.push(v);
        });
        return wrap(out);
      },
      expand: function (key) {
        const out = [];
        const queue = arr.slice();
        while (queue.length) {
          const x = queue.shift();
          out.push(x);
          const kids = x && x[key];
          if (kids) queue.push.apply(queue, toArray(kids));
        }
        return wrap(out);
      },
      toString: function () { return '[' + arr.map(valueText).join(', ') + ']'; },
      toJSON: function () { return arr; },
      [Symbol.iterator]: function () { return arr[Symbol.iterator](); },
    };
    // An array as target makes `Array.isArray(x)` true, which many view scripts check;
    // every lookup still goes to `api` and `arr`.
    const proxy = new Proxy([], {
      get: function (_t, prop) {
        if (typeof prop === 'symbol' || prop in api) return api[prop];
        if (/^\d+$/.test(prop)) return arr[Number(prop)];
        // Swizzling: pages.file.name maps every element to that field.
        return api.to(prop);
      },
      has: function (_t, prop) { return prop in api || (typeof prop === 'string' && /^\d+$/.test(prop) && Number(prop) < arr.length); },
    });
    return proxy;
  }

  /** Arrays inside page data become DataArrays, as in Dataview. */
  function deepWrap(v) {
    if (isDataArray(v)) return v; // shared objects (a task is in file.tasks and file.lists) come by twice
    if (Array.isArray(v)) return wrap(v.map(deepWrap));
    if (v && typeof v === 'object' && v.constructor === Object) {
      Object.keys(v).forEach(function (k) { v[k] = deepWrap(v[k]); });
    }
    return v;
  }

  // ── Page index ─────────────────────────────────────────────────────────────
  let pages = [];
  const byPath = new Map(), byPathNoExt = new Map(), byName = new Map(), bySlug = new Map();

  function canonicalKey(k) { return k.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^\p{L}\p{N}-]/gu, ''); }

  function addField(target, key, value) {
    if (key === 'file') return;
    if (key in target) {
      const old = target[key];
      target[key] = (Array.isArray(old) ? old : [old]).concat(value);
    } else {
      target[key] = value;
    }
    const canon = canonicalKey(key);
    if (canon && canon !== key && !(canon in target)) target[canon] = target[key];
  }

  function buildIndex(raw) {
    // Paths first, so links in field values can be resolved.
    raw.forEach(function (p) {
      const entry = { file: { path: p.path, name: p.name, slug: p.slug } };
      byPath.set(p.path.toLowerCase(), entry);
      byPathNoExt.set(p.path.replace(/\.md$/i, '').toLowerCase(), entry);
      if (!byName.has(p.name.toLowerCase())) byName.set(p.name.toLowerCase(), entry);
      bySlug.set(p.slug, entry);
    });
    pages = raw.map(function (p) {
      const page = byPath.get(p.path.toLowerCase());
      const link = Link.file(p.path);
      const ctime = p.ctime ? luxon.DateTime.fromISO(p.ctime) : null;
      const mtime = p.mtime ? luxon.DateTime.fromISO(p.mtime) : null;
      const dayMatch = /(\d{4}-\d{2}-\d{2})/.exec(p.name);
      const tasks = (p.tasks || []).map(function (t) { return makeTask(t, p.path, link); });
      Object.assign(page.file, {
        folder: p.folder,
        ext: p.ext,
        link: link,
        size: p.size,
        ctime: ctime,
        mtime: mtime,
        cday: ctime && ctime.startOf('day'),
        mday: mtime && mtime.startOf('day'),
        day: dayMatch ? luxon.DateTime.fromISO(dayMatch[1]) : undefined,
        tags: p.tags || [],
        etags: p.etags || [],
        aliases: p.aliases || [],
        outlinks: (p.outlinks || []).map(function (x) { return Link.file(x); }),
        inlinks: (p.inlinks || []).map(function (x) { return Link.file(x); }),
        frontmatter: p.frontmatter || {},
        tasks: tasks,
        lists: tasks,
        starred: false,
      });
      const fm = parseValue(p.frontmatter || {}, false);
      Object.keys(fm).forEach(function (k) { addField(page, k, fm[k]); });
      const inline = parseValue(p.fields || {}, true);
      Object.keys(inline).forEach(function (k) { addField(page, k, inline[k]); });
      return page;
    });
    pages.forEach(function (p) { deepWrap(p); });
    return pages;
  }

  const TASK_FIELD_RE = /[\[(]([^\[\]():]+?)::\s*([^\[\]()]*?)\s*[\])]/g;
  const TASK_EMOJI = { '📅': 'due', '🗓': 'due', '✅': 'completion', '➕': 'created', '⏳': 'scheduled', '🛫': 'start' };

  function makeTask(t, path, link) {
    const task = {
      text: t.text,
      visual: t.text,
      status: t.status,
      completed: t.completed,
      fullyCompleted: t.completed,
      checked: t.checked,
      task: true,
      real: true,
      line: t.line,
      path: path,
      link: link,
      section: link,
      tags: t.tags || [],
      children: [],
      subtasks: [],
      outlinks: [],
    };
    let m;
    TASK_FIELD_RE.lastIndex = 0;
    while ((m = TASK_FIELD_RE.exec(t.text))) task[m[1].trim()] = parseValue(m[2], true);
    Object.keys(TASK_EMOJI).forEach(function (emoji) {
      const d = new RegExp(emoji + '\\uFE0F?\\s*(\\d{4}-\\d{2}-\\d{2})').exec(t.text);
      if (d) task[TASK_EMOJI[emoji]] = luxon.DateTime.fromISO(d[1]);
    });
    return task;
  }

  function resolvePage(target) {
    if (!target) return undefined;
    if (target instanceof Link) target = target.path;
    if (target && target.file && target.file.path) return target;
    const t = String(target).replace(/^\[\[|\]\]$/g, '').split('|')[0].split('#')[0].trim().replace(/^\//, '').toLowerCase();
    return byPath.get(t) || byPathNoExt.get(t) || byPath.get(t + '.md') || byName.get(baseName(t));
  }

  // ── Sources: #tag, "folder", [[link]], outgoing([[link]]), and / or / - ─────
  function querySource(source, current) {
    if (source == null || String(source).trim() === '') return pages.slice();
    const tokens = String(source).match(/"[^"]*"|\[\[[^\]]*\]\]|#[^\s()"]+|outgoing\(|incoming\(|\(|\)|-|!|\band\b|\bor\b|[^\s()"]+/gi) || [];
    let pos = 0;
    const peek = function () { return tokens[pos]; };
    const next = function () { return tokens[pos++]; };

    function parseOr() {
      let left = parseAnd();
      while (peek() && peek().toLowerCase() === 'or') {
        next();
        const right = parseAnd();
        const l = left;
        left = function (p) { return l(p) || right(p); };
      }
      return left;
    }
    function parseAnd() {
      let left = parseUnary();
      while (peek() && peek().toLowerCase() === 'and') {
        next();
        const right = parseUnary();
        const l = left;
        left = function (p) { return l(p) && right(p); };
      }
      return left;
    }
    function parseUnary() {
      const t = next();
      if (t === undefined) throw new Error(tr('dvjs_bad_source', { source: source }));
      if (t === '-' || t === '!') {
        const inner = parseUnary();
        return function (p) { return !inner(p); };
      }
      if (t === '(') {
        const inner = parseOr();
        if (next() !== ')') throw new Error(tr('dvjs_bad_source', { source: source }));
        return inner;
      }
      if (/^(outgoing|incoming)\($/i.test(t)) {
        const target = linkTarget(next(), current);
        next(); // ')'
        if (/^outgoing/i.test(t)) {
          const out = target ? toArray(target.file.outlinks).map(function (l) { return l.path; }) : [];
          return function (p) { return out.indexOf(p.file.path) !== -1; };
        }
        return function (p) { return !!target && toArray(p.file.outlinks).some(function (l) { return l.path === target.file.path; }); };
      }
      if (t[0] === '#') {
        const tag = t.toLowerCase();
        return function (p) { return toArray(p.file.tags).some(function (x) { return x.toLowerCase() === tag; }); };
      }
      if (t[0] === '"') {
        const folder = t.slice(1, -1).replace(/^\/|\/$/g, '').toLowerCase();
        return function (p) {
          const path = p.file.path.toLowerCase();
          return !folder || path === folder || path === folder + '.md' || path.startsWith(folder + '/');
        };
      }
      if (t.startsWith('[[')) {
        // Pages that link to the target.
        const target = linkTarget(t, current);
        return function (p) { return !!target && toArray(p.file.outlinks).some(function (l) { return l.path === target.file.path; }); };
      }
      throw new Error(tr('dvjs_bad_source', { source: source }));
    }

    const pred = parseOr();
    if (pos < tokens.length) throw new Error(tr('dvjs_bad_source', { source: source }));
    return pages.filter(pred);
  }

  function linkTarget(token, current) {
    const inner = String(token || '').replace(/^\[\[|\]\]$/g, '').trim();
    return inner === '' || inner === '#' ? current : resolvePage(inner);
  }

  // ── Rendering ──────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function noteHref(page) {
    return '/note/' + page.file.slug.split('/').map(encodeURIComponent).join('/');
  }

  function slugifyHeading(h) {
    return String(h).trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');
  }

  function linkHtml(link) {
    const page = resolvePage(link.path);
    const label = link.display || (link.subpath && link.type === 'header' ? link.subpath : null) || (page ? page.file.name : baseName(link.path));
    if (link.embed && IMAGE_EXT.test(link.path)) {
      return '<img class="dataview-embed" src="/vault-assets/' + link.path.split('/').map(encodeURIComponent).join('/') + '" alt="' + esc(label) + '" loading="lazy">';
    }
    if (!page) {
      const asset = /\.[a-z0-9]{2,5}$/i.test(link.path) && !/\.md$/i.test(link.path);
      const href = asset ? '/vault-assets/' + link.path.split('/').map(encodeURIComponent).join('/') : '/note/' + encodeURIComponent(link.path.replace(/\.md$/i, ''));
      return '<a class="internal' + (asset ? '' : ' broken') + '" href="' + esc(href) + '">' + esc(label) + '</a>';
    }
    const anchor = link.subpath && link.type === 'header' ? '#' + slugifyHeading(link.subpath) : '';
    return '<a class="internal" href="' + esc(noteHref(page) + anchor) + '">' + esc(label) + '</a>';
  }

  /** Inline Markdown: code, wikilinks, links, tags, bold, italic, strike, highlight. HTML is escaped. */
  function inlineMarkdown(text) {
    const held = [];
    const hold = function (html) { held.push(html); return '\u0000' + (held.length - 1) + '\u0000'; };
    let s = String(text);
    s = s.replace(/`([^`]+)`/g, function (_, c) { return hold('<code>' + esc(c) + '</code>'); });
    s = s.replace(/(!)?\[\[([^\]|#^]*)([#^][^\]|]*)?(?:\|([^\]]*))?\]\]/g, function (_, bang, target, sub, display) {
      return hold(linkHtml(makeLink(target, sub, display, !!bang)));
    });
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, function (all, label, url) {
      if (!/^(https?:|mailto:|\/|#|\.{0,2}\/)/i.test(url)) return all;
      const external = /^https?:/i.test(url);
      return hold('<a href="' + esc(url) + '"' + (external ? ' class="external" target="_blank" rel="noopener"' : '') + '>' + esc(label) + '</a>');
    });
    s = s.replace(/(^|\s)#([\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu, function (_, pre, tag) {
      return pre + hold('<a class="tag" href="/search?tag=' + encodeURIComponent(tag) + '">#' + esc(tag) + '</a>');
    });
    s = esc(s)
      .replace(/\*\*(.+?)\*\*|__(.+?)__/g, function (_, a, b) { return '<strong>' + (a || b) + '</strong>'; })
      .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)|(^|[^_\w])_(?!\s)(.+?)_(?!\w)/g, function (_, p1, a, p2, b) {
        return (p1 || p2 || '') + '<em>' + (a || b) + '</em>';
      })
      .replace(/~~(.+?)~~/g, '<del>$1</del>')
      .replace(/==(.+?)==/g, '<mark>$1</mark>');
    return s.replace(/\u0000(\d+)\u0000/g, function (_, i) { return held[Number(i)]; });
  }

  /** Block Markdown as produced by dv.markdownTable / markdownList / markdownTaskList and short texts. */
  function markdownToHtml(text) {
    const lines = String(text).replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      // Fenced code; ```mermaid becomes a diagram (static/js/mermaid.js), as in Obsidian.
      const fence = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/.exec(line);
      if (fence) {
        const code = [];
        i++;
        while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && lines[i].trim().replace(/[`~]/g, '') === '')) code.push(lines[i++]);
        i++; // closing fence
        out.push('<pre><code' + (fence[2] ? ' class="language-' + esc(fence[2].toLowerCase()) + '"' : '') + '>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        out.push('<h' + heading[1].length + '>' + inlineMarkdown(heading[2]) + '</h' + heading[1].length + '>');
        i++;
        continue;
      }
      if (/^\s*\|/.test(line)) {
        const rows = [];
        while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
        const cells = function (r) { return r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(function (c) { return c.trim().replace(/\\\|/g, '|'); }); };
        const isRule = function (r) { return /^\s*\|?\s*:?-{2,}/.test(r); };
        const head = cells(rows[0]);
        const body = rows.slice(isRule(rows[1] || '') ? 2 : 1);
        out.push('<table class="dataview-table"><thead><tr>' + head.map(function (c) { return '<th>' + inlineMarkdown(c) + '</th>'; }).join('') +
          '</tr></thead><tbody>' + body.map(function (r) {
            return '<tr>' + cells(r).map(function (c) { return '<td>' + inlineMarkdown(c) + '</td>'; }).join('') + '</tr>';
          }).join('') + '</tbody></table>');
        continue;
      }
      if (/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\s*(?:[-*+]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++]);
        const ordered = /^\s*\d+\./.test(items[0]);
        out.push((ordered ? '<ol' : '<ul') + ' class="dataview-list">' + items.map(function (it) {
          const body = it.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '');
          const task = /^\[(.)\]\s?(.*)$/.exec(body);
          if (task) {
            const done = task[1] !== ' ';
            return '<li class="task-list-item' + (done ? ' is-checked' : '') + '"><input type="checkbox" disabled' + (done ? ' checked' : '') + '> ' + inlineMarkdown(task[2]) + '</li>';
          }
          return '<li>' + inlineMarkdown(body) + '</li>';
        }).join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*\||\s*(?:[-*+]|\d+\.)\s|\s*(?:`{3,}|~{3,}))/.test(lines[i])) para.push(lines[i++]);
      out.push(para.map(inlineMarkdown).join('<br>'));
    }
    return out.join('');
  }

  function formatDate(d) {
    const local = d.setLocale(LANG);
    const midnight = d.hour === 0 && d.minute === 0 && d.second === 0 && d.millisecond === 0;
    return local.toLocaleString(midnight ? luxon.DateTime.DATE_FULL : luxon.DateTime.DATETIME_MED);
  }

  /** Plain text of a value (join, toString, Markdown export). */
  function valueText(v) {
    if (v == null) return '';
    if (v instanceof Link) return v.markdown();
    if (isDateTime(v)) return formatDate(v);
    if (isDuration(v)) return v.toHuman ? v.toHuman() : v.toISO();
    if (isDataArray(v) || Array.isArray(v)) return toArray(v).map(valueText).join(', ');
    if (typeof v === 'object' && typeof v.text === 'string' && v.task) return v.text;
    if (typeof v === 'object') return JSON.stringify(v);
    return String(v);
  }

  /** A value as DOM, like Dataview renders it in tables and lists. */
  function renderValue(v, inTable) {
    const span = document.createElement('span');
    if (v instanceof Node) { span.appendChild(v); return span; }
    if (v == null || v === '') { span.textContent = inTable ? '-' : ''; return span; }
    if (v instanceof Link) { span.innerHTML = linkHtml(v); return span; }
    if (isDateTime(v)) { span.textContent = formatDate(v); return span; }
    if (isDuration(v)) { span.textContent = valueText(v); return span; }
    if (isDataArray(v) || Array.isArray(v)) {
      const items = toArray(v);
      if (!items.length) { span.textContent = inTable ? '-' : ''; return span; }
      const ul = document.createElement('ul');
      ul.className = 'dataview-inline-list';
      items.forEach(function (x) {
        const li = document.createElement('li');
        li.appendChild(renderValue(x, false));
        ul.appendChild(li);
      });
      span.appendChild(ul);
      return span;
    }
    if (typeof v === 'object' && v.task && typeof v.text === 'string') { span.innerHTML = inlineMarkdown(v.text); return span; }
    if (typeof v === 'object') {
      const ul = document.createElement('ul');
      ul.className = 'dataview-inline-list';
      Object.keys(v).forEach(function (k) {
        const li = document.createElement('li');
        li.innerHTML = '<strong>' + esc(k) + ':</strong> ';
        li.appendChild(renderValue(v[k], false));
        ul.appendChild(li);
      });
      span.appendChild(ul);
      return span;
    }
    if (typeof v === 'string') { span.innerHTML = inlineMarkdown(v); return span; }
    span.textContent = String(v);
    return span;
  }

  function applyOptions(el, opts) {
    if (!opts) return el;
    const cls = opts.cls;
    if (cls) (Array.isArray(cls) ? cls : String(cls).split(/\s+/)).filter(Boolean).forEach(function (c) { el.classList.add(c); });
    if (opts.attr) Object.keys(opts.attr).forEach(function (k) { el.setAttribute(k, opts.attr[k]); });
    return el;
  }

  // ── The `dv` object of one block ────────────────────────────────────────────
  function makeDv(container, currentSlug) {
    const current = bySlug.get(currentSlug);

    function el(tag, text, opts) {
      const node = applyOptions(document.createElement(tag), opts);
      if (text instanceof Node) node.appendChild(text);
      else if (text != null && text !== '') {
        // Code blocks are rendered whatever the tag, as Obsidian does for dv.span("```mermaid …").
        if (typeof text === 'string') node.innerHTML = /\n/.test(text) && (tag === 'div' || FENCE_RE.test(text)) ? markdownToHtml(text) : inlineMarkdown(text);
        else node.appendChild(renderValue(text, false));
      }
      ((opts && opts.container) || container).appendChild(node);
      return node;
    }

    function table(headers, rows) {
      const t = document.createElement('table');
      t.className = 'dataview-table';
      const head = t.createTHead().insertRow();
      toArray(headers || []).forEach(function (h) {
        const th = document.createElement('th');
        th.appendChild(renderValue(h, false));
        head.appendChild(th);
      });
      const body = t.createTBody();
      toArray(rows || []).forEach(function (row) {
        const tr = body.insertRow();
        toArray(row).forEach(function (cell) { tr.insertCell().appendChild(renderValue(cell, true)); });
      });
      const wrapDiv = document.createElement('div');
      wrapDiv.className = 'dataview-table-wrap';
      wrapDiv.appendChild(t);
      container.appendChild(wrapDiv);
      return wrapDiv;
    }

    function list(values) {
      const ul = document.createElement('ul');
      ul.className = 'dataview-list';
      toArray(values || []).forEach(function (v) {
        const li = document.createElement('li');
        li.appendChild(renderValue(v, false));
        ul.appendChild(li);
      });
      container.appendChild(ul);
      return ul;
    }

    function taskItems(tasks) {
      const ul = document.createElement('ul');
      ul.className = 'contains-task-list dataview-task-list';
      tasks.forEach(function (t) {
        const li = document.createElement('li');
        const done = t.status !== ' ' && t.status != null ? true : !!t.completed;
        li.className = 'task-list-item' + (done ? ' is-checked' : '');
        li.innerHTML = '<input type="checkbox" disabled' + (done ? ' checked' : '') + '> ' + inlineMarkdown(t.text || '');
        ul.appendChild(li);
      });
      return ul;
    }

    function taskList(tasks, groupByFile) {
      const all = toArray(tasks || []);
      const wrapDiv = document.createElement('div');
      wrapDiv.className = 'dataview-tasks';
      if (groupByFile === false) {
        wrapDiv.appendChild(taskItems(all));
      } else {
        const groups = new Map();
        all.forEach(function (t) {
          const key = t.path || '';
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(t);
        });
        Array.from(groups.keys()).sort(function (a, b) { return compare(baseName(a), baseName(b)); }).forEach(function (path) {
          const h = document.createElement('h4');
          h.className = 'dataview-task-file';
          h.innerHTML = linkHtml(Link.file(path));
          wrapDiv.appendChild(h);
          wrapDiv.appendChild(taskItems(groups.get(path)));
        });
      }
      container.appendChild(wrapDiv);
      return wrapDiv;
    }

    const mdCell = function (v) { return valueText(v).replace(/\|/g, '\\|').replace(/\n/g, ' '); };

    const dv = {
      container: container,
      luxon: luxon,
      current: function () { return current; },
      page: function (path) { return resolvePage(path); },
      pages: function (source) { return wrap(querySource(source, current)); },
      pagePaths: function (source) { return wrap(querySource(source, current).map(function (p) { return p.file.path; })); },
      array: function (v) { return wrap(toArray(v)); },
      isArray: function (v) { return Array.isArray(v) || isDataArray(v); },
      fileLink: function (path, embed, display) { return Link.file(resolvePage(path) ? resolvePage(path).file.path : path, embed, display); },
      sectionLink: function (path, section, embed, display) { return Link.header(resolvePage(path) ? resolvePage(path).file.path : path, section, embed, display); },
      blockLink: function (path, block, embed, display) { return Link.block(resolvePage(path) ? resolvePage(path).file.path : path, block, embed, display); },
      date: function (v) {
        if (isDateTime(v)) return v;
        if (v instanceof Link) { const p = resolvePage(v); return p && p.file.day; }
        const s = String(v || '').trim().toLowerCase();
        const now = luxon.DateTime.local();
        const named = {
          now: now, today: now.startOf('day'), tomorrow: now.startOf('day').plus({ days: 1 }), yesterday: now.startOf('day').minus({ days: 1 }),
          sow: now.startOf('week'), eow: now.endOf('week'), som: now.startOf('month'), eom: now.endOf('month'), soy: now.startOf('year'), eoy: now.endOf('year'),
        };
        if (named[s]) return named[s];
        const d = luxon.DateTime.fromISO(String(v).trim().replace(' ', 'T'));
        return d.isValid ? d : null;
      },
      duration: function (v) {
        if (isDuration(v)) return v;
        const units = { s: 'seconds', sec: 'seconds', secs: 'seconds', second: 'seconds', seconds: 'seconds', m: 'minutes', min: 'minutes', mins: 'minutes', minute: 'minutes', minutes: 'minutes', h: 'hours', hr: 'hours', hrs: 'hours', hour: 'hours', hours: 'hours', d: 'days', day: 'days', days: 'days', w: 'weeks', wk: 'weeks', wks: 'weeks', week: 'weeks', weeks: 'weeks', mo: 'months', month: 'months', months: 'months', y: 'years', yr: 'years', yrs: 'years', year: 'years', years: 'years' };
        const parts = {};
        const re = /(-?\d+(?:\.\d+)?)\s*([a-z]+)/gi;
        let m, found = false;
        while ((m = re.exec(String(v)))) {
          const unit = units[m[2].toLowerCase()];
          if (!unit) return null;
          parts[unit] = (parts[unit] || 0) + Number(m[1]);
          found = true;
        }
        return found ? luxon.Duration.fromObject(parts) : null;
      },
      parse: function (v) { return parseValue(v, true); },
      compare: compare,
      equal: equal,
      clone: function (v) { return v == null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v)); },
      literal: function (v) { return v; },

      el: el,
      header: function (level, text, opts) { return el('h' + Math.min(6, Math.max(1, Number(level) || 1)), text, opts); },
      paragraph: function (text, opts) {
        const p = applyOptions(document.createElement('p'), opts);
        if (text instanceof Node) p.appendChild(text);
        else if (typeof text === 'string' && /\n|^\s*(?:\||#{1,6}\s|[-*+]\s|\d+\.\s)/.test(text)) {
          const div = applyOptions(document.createElement('div'), opts);
          div.innerHTML = markdownToHtml(text);
          ((opts && opts.container) || container).appendChild(div);
          return div;
        } else if (typeof text === 'string') p.innerHTML = inlineMarkdown(text);
        else p.appendChild(renderValue(text, false));
        ((opts && opts.container) || container).appendChild(p);
        return p;
      },
      span: function (text, opts) { return el('span', text, opts); },
      table: table,
      list: list,
      taskList: taskList,
      markdownTable: function (headers, rows) {
        const hs = toArray(headers || []);
        return '| ' + hs.map(mdCell).join(' | ') + ' |\n| ' + hs.map(function () { return '---'; }).join(' | ') + ' |\n' +
          toArray(rows || []).map(function (r) { return '| ' + toArray(r).map(mdCell).join(' | ') + ' |'; }).join('\n');
      },
      markdownList: function (values) { return toArray(values || []).map(function (v) { return '- ' + valueText(v); }).join('\n'); },
      markdownTaskList: function (tasks) {
        return toArray(tasks || []).map(function (t) { return '- [' + (t.status || (t.completed ? 'x' : ' ')) + '] ' + t.text; }).join('\n');
      },
      view: async function (path, input) {
        const base = '/vault-assets/' + String(path).replace(/^\/|\.js$/g, '').split('/').map(encodeURIComponent).join('/');
        let res = await fetch(base + '.js', { credentials: 'same-origin' });
        let cssUrl = null;
        if (!res.ok) {
          res = await fetch(base + '/view.js', { credentials: 'same-origin' });
          cssUrl = base + '/view.css';
        }
        if (!res.ok) throw new Error(tr('dvjs_view_missing', { path: path }));
        if (cssUrl) {
          const css = await fetch(cssUrl, { credentials: 'same-origin' });
          if (css.ok) {
            const style = document.createElement('style');
            style.textContent = await css.text();
            container.appendChild(style);
          }
        }
        return run(await res.text(), dv, input);
      },
      io: {
        load: function () { return Promise.reject(new Error(tr('dvjs_unsupported', { name: 'dv.io' }))); },
        csv: function () { return Promise.reject(new Error(tr('dvjs_unsupported', { name: 'dv.io' }))); },
        normalize: function (p) { return p; },
      },
      execute: function () { throw new Error(tr('dvjs_unsupported', { name: 'dv.execute' })); },
      executeJs: function () { throw new Error(tr('dvjs_unsupported', { name: 'dv.executeJs' })); },
      component: { register: function () {}, registerEvent: function () {}, registerDomEvent: function () {}, load: function () {}, unload: function () {} },
      settings: { renderNullAs: '-', taskCompletionTracking: false },
      func: {},
      evaluate: function () { throw new Error(tr('dvjs_unsupported', { name: 'dv.evaluate' })); },
    };
    return dv;
  }

  // ── Obsidian's element helpers (createDiv, createEl, empty, …) ─────────────
  function applyInfo(el, o) {
    if (o == null) return el;
    if (typeof o === 'string') { el.textContent = o; return el; }
    if (o.cls) (Array.isArray(o.cls) ? o.cls : String(o.cls).split(/\s+/)).filter(Boolean).forEach(function (c) { el.classList.add(c); });
    if (o.text != null) {
      if (o.text instanceof Node) el.appendChild(o.text);
      else el.textContent = String(o.text);
    }
    if (o.attr) Object.keys(o.attr).forEach(function (k) {
      const v = o.attr[k];
      if (v === null || v === false) el.removeAttribute(k);
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    ['title', 'href', 'type', 'placeholder', 'value'].forEach(function (k) { if (o[k] != null) el.setAttribute(k, o[k]); });
    if (o.value != null && 'value' in el) el.value = o.value;
    if (o.parent) {
      if (o.prepend) o.parent.prepend(el);
      else o.parent.appendChild(el);
    }
    return el;
  }

  function installObsidianDom() {
    const define = function (proto, name, fn) {
      if (!(name in proto)) Object.defineProperty(proto, name, { value: fn, configurable: true, writable: true });
    };
    const createEl = function (tag, o, callback) {
      const el = applyInfo(document.createElement(tag), o);
      if (o && o.prepend) this.prepend(el);
      else this.appendChild(el);
      if (callback) callback(el);
      return el;
    };
    [Node.prototype].forEach(function (proto) {
      define(proto, 'createEl', createEl);
      define(proto, 'createDiv', function (o, cb) { return this.createEl('div', o, cb); });
      define(proto, 'createSpan', function (o, cb) { return this.createEl('span', o, cb); });
      define(proto, 'empty', function () { while (this.firstChild) this.removeChild(this.firstChild); });
      define(proto, 'detach', function () { if (this.parentNode) this.parentNode.removeChild(this); });
      define(proto, 'appendText', function (t) { this.appendChild(document.createTextNode(t)); });
      define(proto, 'setText', function (t) { this.textContent = t instanceof Node ? '' : String(t); if (t instanceof Node) this.appendChild(t); });
      define(proto, 'getText', function () { return this.textContent; });
    });
    const el = HTMLElement.prototype;
    define(el, 'addClass', function () { const cl = this.classList; Array.prototype.slice.call(arguments).flat().forEach(function (c) { cl.add(c); }); });
    define(el, 'addClasses', function (list) { this.addClass(list); });
    define(el, 'removeClass', function () { const cl = this.classList; Array.prototype.slice.call(arguments).flat().forEach(function (c) { cl.remove(c); }); });
    define(el, 'removeClasses', function (list) { this.removeClass(list); });
    define(el, 'toggleClass', function (c, on) { this.classList.toggle(c, on); });
    define(el, 'hasClass', function (c) { return this.classList.contains(c); });
    define(el, 'setAttr', function (k, v) { if (v === null) this.removeAttribute(k); else this.setAttribute(k, String(v)); });
    define(el, 'setAttrs', function (obj) { const self = this; Object.keys(obj).forEach(function (k) { self.setAttr(k, obj[k]); }); });
    define(el, 'getAttr', function (k) { return this.getAttribute(k); });
    define(el, 'show', function () { this.style.display = ''; });
    define(el, 'hide', function () { this.style.display = 'none'; });
    define(el, 'toggle', function (show) { this.style.display = show ? '' : 'none'; });
    define(el, 'toggleVisibility', function (v) { this.style.visibility = v ? '' : 'hidden'; });
    define(el, 'isShown', function () { return this.style.display !== 'none' && !!this.offsetParent; });
    define(el, 'find', function (sel) { return this.querySelector(sel); });
    define(el, 'findAll', function (sel) { return Array.from(this.querySelectorAll(sel)); });
    define(el, 'setCssStyles', function (styles) { Object.assign(this.style, styles); });
    define(el, 'setCssProps', function (props) { const self = this; Object.keys(props).forEach(function (k) { self.style.setProperty(k, props[k]); }); });
    define(el, 'onClickEvent', function (fn, opts) { this.addEventListener('click', fn, opts); this.addEventListener('auxclick', fn, opts); });
    ['createEl', 'createDiv', 'createSpan', 'createFragment'].forEach(function (name) {
      if (name in window) return;
      window[name] = name === 'createFragment'
        ? function (cb) { const f = document.createDocumentFragment(); if (cb) cb(f); return f; }
        : function (tag, o, cb) {
          if (name !== 'createEl') { cb = o; o = tag; tag = name === 'createDiv' ? 'div' : 'span'; }
          const el = applyInfo(document.createElement(tag), o);
          if (cb) cb(el);
          return el;
        };
    });
  }

  /** The part of Obsidian's `app` that view scripts use to open notes. */
  const obsidianApp = {
    workspace: {
      openLinkText: function (linktext, sourcePath, newLeaf) {
        const [target, heading] = String(linktext).split('#');
        const page = resolvePage(target);
        const href = page ? noteHref(page) + (heading ? '#' + slugifyHeading(heading) : '') : '/note/' + encodeURIComponent(String(target).replace(/\.md$/i, ''));
        if (newLeaf) window.open(href, '_blank', 'noopener');
        else location.href = href;
        return Promise.resolve();
      },
      getActiveFile: function () { return null; },
    },
    vault: { getName: function () { return document.title.split(' — ').pop(); } },
  };

  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

  function run(code, dv, input) {
    // `app` is a global in Obsidian; a script that declares its own `app` gets none from us.
    let fn;
    try {
      fn = new AsyncFunction('dv', 'input', 'app', code);
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      fn = new AsyncFunction('dv', 'input', code);
    }
    return fn.call({ container: dv.container, component: dv.component }, dv, input, obsidianApp);
  }

  function showError(container, err) {
    const box = document.createElement('div');
    box.className = 'dataview-error';
    box.innerHTML = '<strong>' + esc(tr('dvjs_error')) + '</strong> ' + esc(err && err.message ? err.message : String(err));
    container.appendChild(box);
  }

  // ── Run all blocks ─────────────────────────────────────────────────────────
  async function start() {
    blocks.forEach(function (b) {
      const status = document.createElement('div');
      status.className = 'dataview-loading';
      status.textContent = tr('dvjs_loading');
      b.appendChild(status);
    });
    installObsidianDom();
    try {
      await loadIndex();
    } catch (e) {
      blocks.forEach(function (b) {
        b.querySelector('.dataview-loading')?.remove();
        showError(b, e);
      });
      return;
    }
    for (const block of blocks) {
      const src = block.querySelector('.dataviewjs-src');
      const code = src ? src.textContent : '';
      block.innerHTML = '';
      try {
        await run(code, makeDv(block, block.dataset.source || ''), undefined);
      } catch (e) {
        showError(block, e);
        console.error('DataviewJS', e);
      }
    }
    if (window.MathJax && MathJax.typesetPromise) {
      MathJax.startup.promise.then(function () { return MathJax.typesetPromise(blocks); }).catch(function () {});
    }
  }

  // static/js/mermaid.js waits for this, so diagrams built from Dataview data are drawn
  // together with the rest of the page.
  window.dataviewjsDone = start();
})();
