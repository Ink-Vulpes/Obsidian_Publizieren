/* advanced-search.js — /search page: full text + tag + metadata filters via GraphQL `search_notes`.
   The current search is mirrored in the URL (?q=…&tag=…&tagops=and,or&meta=key=value&metaops=or&limit=…) so it can be shared. */
(function () {
  const form = document.getElementById('find-search');
  if (!form) return;

  const textInput = document.getElementById('find-text');
  const tagBox = document.getElementById('find-tags');
  const tagInput = document.getElementById('find-tag-input');
  const metaRows = document.getElementById('find-meta-rows');
  const limitSelect = document.getElementById('find-limit');
  const statusEl = document.getElementById('find-status');
  const resultsEl = document.getElementById('find-results');

  const sortDirSelect = document.getElementById('find-sort-dir');

  const SEARCH_QUERY = `query($text:String,$tags:[String!],$metadata:[MetadataFilterInput!],$tagOps:[LogicOp!],$metadataOps:[LogicOp!],$limit:Int,$sort:SearchSortInput){
    search_notes(text:$text,tags:$tags,metadata:$metadata,tag_ops:$tagOps,metadata_ops:$metadataOps,limit:$limit,sort:$sort){slug title tags excerpt created modified frontmatter{key value}}}`;
  const FACETS_QUERY = '{search_facets{tags{name count} metadata_keys{name count kind}}}';
  const ICON_X = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  // Direction choices per value type; the first one is the default.
  const DIRECTIONS = {
    text:    [['asc', T('dir_az')], ['desc', T('dir_za')]],
    date:    [['desc', T('dir_new_old')], ['asc', T('dir_old_new')]],
    number:  [['asc', T('dir_num_asc')], ['desc', T('dir_num_desc')]],
    boolean: [['desc', T('dir_yes_first')], ['asc', T('dir_no_first')]],
  };
  const KIND_LABELS = { date: T('kind_date'), number: T('kind_number'), boolean: T('kind_boolean'), text: T('kind_text') };

  let tags = [];            // [{ name, op }]; op connects a tag with the one before it
  let requestId = 0;
  let debounceTimer = null;
  let sortBy = 'name';      // name | created | modified | field:<key>
  let sortDir = null;       // asc | desc; null = default for the type
  let fieldKinds = {};      // metadata key → date | number | boolean | text

  // ── Helpers ────────────────────────────────────────────────────────────────
  function esc(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /** Same splitting as the server: words, "quoted phrases" stay together. */
  function searchTerms(text) {
    const terms = [];
    text.split('"').forEach(function (part, i) {
      if (i % 2 === 1) { if (part.trim()) terms.push(part.trim()); }
      else part.split(/\s+/).filter(Boolean).forEach(function (w) { terms.push(w); });
    });
    return terms;
  }

  /** Marks terms in the raw text, escaping each piece (never matches inside entities). */
  function highlight(text, terms) {
    if (!terms.length) return esc(text);
    const pattern = terms
      .map(function (t) { return t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); })
      .sort(function (a, b) { return b.length - a.length; })
      .join('|');
    return String(text).split(new RegExp('(' + pattern + ')', 'gi')).map(function (part, i) {
      return i % 2 ? '<mark>' + esc(part) + '</mark>' : esc(part);
    }).join('');
  }

  function noteHref(slug) {
    return '/note/' + slug.split('/').map(encodeURIComponent).join('/');
  }

  // ── AND / OR between entries (AND binds stronger than OR) ──────────────────
  function normalizeOp(op, fallback) {
    op = String(op || '').toUpperCase();
    return op === 'AND' || op === 'OR' ? op : fallback;
  }

  /** Toggle showing how an entry connects to the one before it; calls onChange with the new op. */
  function opButton(op, onChange) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'find-op';
    function show() {
      const label = T(op === 'AND' ? 'op_and' : 'op_or');
      const other = T(op === 'AND' ? 'op_or' : 'op_and');
      btn.textContent = label;
      btn.classList.toggle('is-and', op === 'AND');
      btn.setAttribute('aria-label', T('op_toggle', { op: label, other: other }));
      btn.title = T('op_toggle', { op: label, other: other });
    }
    btn.addEventListener('click', function () {
      op = op === 'AND' ? 'OR' : 'AND';
      show();
      onChange(op);
    });
    show();
    return btn;
  }

  // ── Tag chips ──────────────────────────────────────────────────────────────
  function normalizeTag(t) { return t.trim().replace(/^#/, '').trim(); }

  function addTag(raw, search, op) {
    const tag = normalizeTag(raw);
    if (!tag || tags.some(function (t) { return t.name.toLowerCase() === tag.toLowerCase(); })) return;
    tags.push({ name: tag, op: normalizeOp(op, 'OR') });
    renderTags();
    if (search !== false) runSearch();
  }

  function removeTag(tag) {
    tags = tags.filter(function (t) { return t !== tag; });
    renderTags();
    runSearch();
  }

  function renderTags() {
    tagBox.querySelectorAll('.find-chip, .find-op').forEach(function (c) { c.remove(); });
    tags.forEach(function (tag, i) {
      if (i > 0) {
        tagBox.insertBefore(opButton(tag.op, function (op) {
          tag.op = op;
          runSearch();
        }), tagInput);
      }
      const chip = document.createElement('span');
      chip.className = 'find-chip';
      chip.innerHTML = '#' + esc(tag.name) + '<button type="button" aria-label="' + esc(T('remove_tag', { tag: tag.name })) + '">' + ICON_X + '</button>';
      chip.querySelector('button').addEventListener('click', function () { removeTag(tag); });
      tagBox.insertBefore(chip, tagInput);
    });
    markActiveFacets();
  }

  tagInput.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ',') && tagInput.value.trim()) {
      e.preventDefault();
      addTag(tagInput.value);
      tagInput.value = '';
    } else if (e.key === 'Enter') {
      e.preventDefault();
      runSearch();
    } else if (e.key === 'Backspace' && !tagInput.value && tags.length) {
      removeTag(tags[tags.length - 1]);
    }
  });
  // Picking an entry from the suggestion list fires `input` with the full value.
  tagInput.addEventListener('input', function (e) {
    const opts = document.getElementById('find-tag-list').options;
    if (e.inputType === 'insertReplacementText' || Array.prototype.some.call(opts, function (o) { return o.value === tagInput.value; })) {
      addTag(tagInput.value);
      tagInput.value = '';
    }
  });
  tagBox.addEventListener('click', function (e) { if (e.target === tagBox) tagInput.focus(); });

  // ── Metadata conditions ────────────────────────────────────────────────────
  function addMetaRow(key, value, focus, op) {
    const item = document.createElement('div');
    item.className = 'find-meta-item';
    item.dataset.op = normalizeOp(op, 'AND');
    item.appendChild(opButton(item.dataset.op, function (next) {
      item.dataset.op = next;
      runSearch();
    }));
    const row = document.createElement('div');
    row.className = 'find-meta-row';
    row.innerHTML =
      '<input type="text" class="find-meta-key" list="find-key-list" placeholder="' + esc(T('meta_key_placeholder')) + '" aria-label="' + esc(T('meta_key_label')) + '">' +
      '<input type="text" class="find-meta-value" placeholder="' + esc(T('meta_value_placeholder')) + '" aria-label="' + esc(T('meta_value_label')) + '">' +
      '<button type="button" class="find-meta-remove" aria-label="' + esc(T('remove_condition')) + '" title="' + esc(T('remove_condition')) + '">' + ICON_X + '</button>';
    row.querySelector('.find-meta-key').value = key || '';
    row.querySelector('.find-meta-value').value = value || '';
    row.querySelector('.find-meta-remove').addEventListener('click', function () {
      item.remove();
      markActiveFacets();
      runSearch();
    });
    row.querySelectorAll('input').forEach(function (input) {
      input.addEventListener('input', scheduleSearch);
    });
    item.appendChild(row);
    metaRows.appendChild(item);
    if (focus) row.querySelector(key ? '.find-meta-value' : '.find-meta-key').focus();
    markActiveFacets();
  }

  function metaFilters() {
    return Array.prototype.map.call(metaRows.querySelectorAll('.find-meta-item'), function (item) {
      return {
        key: item.querySelector('.find-meta-key').value.trim(),
        value: item.querySelector('.find-meta-value').value.trim(),
        op: item.dataset.op,
      };
    }).filter(function (f) { return f.key; });
  }

  document.getElementById('find-add-meta').addEventListener('click', function () { addMetaRow('', '', true); });

  // ── Sorting ────────────────────────────────────────────────────────────────
  function sortKind() {
    if (sortBy === 'created' || sortBy === 'modified') return 'date';
    if (sortBy.indexOf('field:') === 0) return fieldKinds[sortBy.slice(6)] || 'text';
    return 'text';
  }

  function effectiveDir() {
    const options = DIRECTIONS[sortKind()];
    return options.some(function (o) { return o[0] === sortDir; }) ? sortDir : options[0][0];
  }

  // ── Searchable dropdown ────────────────────────────────────────────────────
  /** Dropdown with a filter field. Options: {value, label, group, badge?}. */
  function createCombo(root, onSelect) {
    const button = root.querySelector('.find-combo-button');
    const valueEl = root.querySelector('.find-combo-value');
    const popup = root.querySelector('.find-combo-popup');
    const search = root.querySelector('.find-combo-search');
    const list = root.querySelector('.find-combo-list');
    let options = [];
    let value = null;
    let visible = [];
    let active = -1;

    // "a" also finds "ä", "Erstellungs" finds "erstellt am" etc.
    function fold(s) { return String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ß/g, 'ss'); }

    function isOpen() { return !popup.hidden; }

    function open(initialText) {
      popup.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      search.value = initialText || '';
      filter();
      search.focus();
    }

    function close(focusButton) {
      if (!isOpen()) return;
      popup.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      search.removeAttribute('aria-activedescendant');
      if (focusButton) button.focus();
    }

    function filter() {
      const q = fold(search.value.trim());
      visible = options.filter(function (o) {
        return !q || fold(o.label).indexOf(q) !== -1 || fold(o.badge || '').indexOf(q) !== -1;
      });
      active = q ? (visible.length ? 0 : -1) : visible.findIndex(function (o) { return o.value === value; });
      if (active === -1 && visible.length) active = 0;
      render();
    }

    function render() {
      const q = search.value.trim();
      list.innerHTML = '';
      if (!visible.length) {
        list.innerHTML = '<li class="find-combo-empty" role="presentation">' + esc(T('no_sort_match')) + '</li>';
        search.removeAttribute('aria-activedescendant');
        return;
      }
      let group = null;
      visible.forEach(function (o, i) {
        if (o.group !== group) {
          group = o.group;
          const header = document.createElement('li');
          header.className = 'find-combo-group';
          header.setAttribute('role', 'presentation');
          header.textContent = group;
          list.appendChild(header);
        }
        const li = document.createElement('li');
        li.id = list.id + '-' + i;
        li.className = 'find-combo-option';
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', String(o.value === value));
        li.innerHTML = '<span class="find-combo-name">' + highlight(o.label, q ? [q] : []) + '</span>' +
          (o.badge ? '<span class="find-combo-kind">' + esc(o.badge) + '</span>' : '');
        li.addEventListener('mousedown', function (e) { e.preventDefault(); }); // keep focus in the search field
        li.addEventListener('mousemove', function () { if (active !== i) setActive(i); });
        li.addEventListener('click', function () { choose(o); });
        list.appendChild(li);
      });
      setActive(active);
    }

    function setActive(i) {
      active = i;
      list.querySelectorAll('.find-combo-option').forEach(function (li, j) {
        li.classList.toggle('is-active', j === i);
      });
      const el = document.getElementById(list.id + '-' + i);
      if (el) {
        search.setAttribute('aria-activedescendant', el.id);
        el.scrollIntoView({ block: 'nearest' });
      }
    }

    function choose(o) {
      value = o.value;
      valueEl.textContent = o.label;
      close(true);
      onSelect(o.value);
    }

    button.addEventListener('click', function () { isOpen() ? close(false) : open(''); });
    button.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        open('');
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
        e.preventDefault(); // start typing on the closed dropdown → search right away
        open(e.key);
      }
    });
    search.addEventListener('input', filter);
    search.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' && visible.length) {
        e.preventDefault();
        setActive(Math.min(active + 1, visible.length - 1));
      } else if (e.key === 'ArrowUp' && visible.length) {
        e.preventDefault();
        setActive(Math.max(active - 1, 0));
      } else if (e.key === 'Home' && visible.length) {
        e.preventDefault();
        setActive(0);
      } else if (e.key === 'End' && visible.length) {
        e.preventDefault();
        setActive(visible.length - 1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (visible[active]) choose(visible[active]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation(); // don't also close the quick search overlay
        close(true);
      } else if (e.key === 'Tab') {
        close(false);
      }
    });
    document.addEventListener('mousedown', function (e) {
      if (isOpen() && !root.contains(e.target)) close(false);
    });

    return {
      setOptions: function (opts) {
        options = opts;
        if (isOpen()) filter();
      },
      setValue: function (v) {
        value = v;
        const o = options.find(function (x) { return x.value === v; });
        valueEl.textContent = o ? o.label : v;
      },
    };
  }

  const BASE_SORT_OPTIONS = [
    { value: 'name', label: T('sort_name'), group: T('group_general') },
    { value: 'created', label: T('sort_created'), group: T('group_general'), badge: T('kind_date') },
    { value: 'modified', label: T('sort_modified'), group: T('group_general'), badge: T('kind_date') },
  ];
  let sortFieldOptions = [];

  const sortCombo = createCombo(document.getElementById('find-sort-by'), function (value) {
    sortBy = value;
    sortDir = null;
    renderSort();
    runSearch();
  });

  /** Keeps the dropdown and the direction select in line with `sortBy` / `sortDir`. */
  function renderSort() {
    let fieldOptions = sortFieldOptions;
    if (sortBy.indexOf('field:') === 0 && !fieldOptions.some(function (o) { return o.value === sortBy; })) {
      // From the URL, before the facets have arrived (or a field no visible note has).
      fieldOptions = fieldOptions.concat([{ value: sortBy, label: sortBy.slice(6), group: T('group_fields') }]);
    }
    sortCombo.setOptions(BASE_SORT_OPTIONS.concat(fieldOptions));
    sortCombo.setValue(sortBy);
    sortDirSelect.innerHTML = DIRECTIONS[sortKind()].map(function (o) {
      return '<option value="' + o[0] + '">' + o[1] + '</option>';
    }).join('');
    sortDirSelect.value = effectiveDir();
  }

  function sortVariable() {
    const field = sortBy.indexOf('field:') === 0 ? sortBy.slice(6) : null;
    return {
      by: field ? 'FIELD' : sortBy.toUpperCase(),
      field: field,
      descending: effectiveDir() === 'desc',
    };
  }

  function fillSortFields(keys) {
    sortFieldOptions = keys
      .filter(function (k) { return k.name.toLowerCase() !== 'tags'; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); })
      .map(function (k) {
        return { value: 'field:' + k.name, label: k.name, group: T('group_fields'), badge: KIND_LABELS[k.kind] || T('kind_text') };
      });
    renderSort();
  }

  sortDirSelect.addEventListener('change', function () {
    sortDir = sortDirSelect.value;
    runSearch();
  });

  function formatDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleDateString(window.__LANG__ || 'de', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  // ── Facets (suggestions + sidebar) ─────────────────────────────────────────
  function renderFacetList(containerId, items, onPick, kind) {
    const box = document.getElementById(containerId);
    box.innerHTML = '';
    if (!items.length) {
      box.innerHTML = '<span class="facet-empty">' + esc(T('none_available')) + '</span>';
      return;
    }
    items.slice(0, 40).forEach(function (f) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'facet-item';
      btn.dataset.kind = kind;
      btn.dataset.name = f.name;
      btn.innerHTML = (kind === 'tag' ? '#' : '') + esc(f.name) + ' <small>' + f.count + '</small>';
      btn.addEventListener('click', function () { onPick(f.name); });
      box.appendChild(btn);
    });
    markActiveFacets();
  }

  function markActiveFacets() {
    const activeTags = tags.map(function (t) { return t.name.toLowerCase(); });
    const activeKeys = metaFilters().map(function (f) { return f.key.toLowerCase(); });
    document.querySelectorAll('.facet-item').forEach(function (btn) {
      const list = btn.dataset.kind === 'tag' ? activeTags : activeKeys;
      btn.classList.toggle('is-active', list.indexOf(btn.dataset.name.toLowerCase()) !== -1);
    });
  }

  async function loadFacets() {
    try {
      const data = await graphqlRequest(FACETS_QUERY);
      const f = data.search_facets;
      document.getElementById('find-tag-list').innerHTML = f.tags.map(function (t) { return '<option value="' + esc(t.name) + '">'; }).join('');
      document.getElementById('find-key-list').innerHTML = f.metadata_keys.map(function (k) { return '<option value="' + esc(k.name) + '">'; }).join('');
      fieldKinds = {};
      f.metadata_keys.forEach(function (k) { fieldKinds[k.name] = k.kind; });
      const dirBefore = effectiveDir();
      fillSortFields(f.metadata_keys);
      // A field's real type may change the direction choices (e.g. a date field from the URL).
      if (effectiveDir() !== dirBefore && sortBy.indexOf('field:') === 0) runSearch();
      renderFacetList('facet-tags', f.tags, function (name) { addTag(name); }, 'tag');
      renderFacetList('facet-keys', f.metadata_keys, function (name) {
        const existing = Array.prototype.find.call(metaRows.querySelectorAll('.find-meta-key'), function (i) { return i.value.toLowerCase() === name.toLowerCase(); });
        if (existing) { existing.closest('.find-meta-row').querySelector('.find-meta-value').focus(); return; }
        addMetaRow(name, '', true);
        runSearch();
      }, 'key');
    } catch (e) {
      ['facet-tags', 'facet-keys'].forEach(function (id) {
        document.getElementById(id).innerHTML = '<span class="facet-empty">' + esc(T('load_failed')) + '</span>';
      });
    }
  }

  /** Connectors for the API and the URL: entry i + 1 → ops[i]. */
  function opsOf(entries) {
    return entries.slice(1).map(function (e) { return e.op; });
  }
  function opsParam(ops, fallback) {
    return ops.some(function (o) { return o !== fallback; }) ? ops.join(',').toLowerCase() : null;
  }

  // ── URL state ──────────────────────────────────────────────────────────────
  function readUrl() {
    const p = new URLSearchParams(location.search);
    textInput.value = p.get('q') || '';
    tags = [];
    const tagOps = (p.get('tagops') || '').split(',');
    p.getAll('tag').forEach(function (t, i) { addTag(t, false, tagOps[i - 1]); });
    metaRows.innerHTML = '';
    const metaOps = (p.get('metaops') || '').split(',');
    p.getAll('meta').forEach(function (m, i) {
      const eq = m.indexOf('=');
      addMetaRow(eq === -1 ? m : m.slice(0, eq), eq === -1 ? '' : m.slice(eq + 1), false, metaOps[i - 1]);
    });
    const limit = p.get('limit');
    if (limit && limitSelect.querySelector('option[value="' + limit + '"]')) limitSelect.value = limit;
    const sort = p.get('sort');
    sortBy = sort && (/^(name|created|modified)$/.test(sort) || sort.indexOf('field:') === 0) ? sort : 'name';
    sortDir = /^(asc|desc)$/.test(p.get('dir') || '') ? p.get('dir') : null;
    renderSort();
  }

  function writeUrl(text, metas) {
    const p = new URLSearchParams();
    if (text) p.set('q', text);
    tags.forEach(function (t) { p.append('tag', t.name); });
    const tagOps = opsParam(opsOf(tags), 'OR');
    if (tagOps) p.set('tagops', tagOps);
    metas.forEach(function (m) { p.append('meta', m.value ? m.key + '=' + m.value : m.key); });
    const metaOps = opsParam(opsOf(metas), 'AND');
    if (metaOps) p.set('metaops', metaOps);
    if (limitSelect.value !== '50') p.set('limit', limitSelect.value);
    if (sortBy !== 'name') p.set('sort', sortBy);
    if (effectiveDir() !== DIRECTIONS[sortKind()][0][0]) p.set('dir', effectiveDir());
    const qs = p.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }

  // ── Search ─────────────────────────────────────────────────────────────────
  function scheduleSearch() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(runSearch, 300);
  }

  function setStatus(text, isError) {
    statusEl.textContent = text;
    statusEl.classList.toggle('is-error', !!isError);
  }

  async function runSearch() {
    clearTimeout(debounceTimer);
    const text = textInput.value.trim();
    const metas = metaFilters();
    const limit = parseInt(limitSelect.value, 10);
    writeUrl(text, metas);
    markActiveFacets();

    if (!text && !tags.length && !metas.length) {
      resultsEl.innerHTML = '';
      setStatus(T('enter_query'));
      return;
    }

    const id = ++requestId;
    setStatus(T('searching'));
    try {
      const data = await graphqlRequest(SEARCH_QUERY, {
        text: text || null,
        tags: tags.length ? tags.map(function (t) { return t.name; }) : null,
        tagOps: tags.length > 1 ? opsOf(tags) : null,
        metadata: metas.length ? metas.map(function (m) { return { key: m.key, value: m.value || null }; }) : null,
        metadataOps: metas.length > 1 ? opsOf(metas) : null,
        limit: limit,
        sort: sortVariable(),
      });
      if (id !== requestId) return; // a newer search is already running
      renderResults(data.search_notes, searchTerms(text), metas, limit);
    } catch (e) {
      if (id !== requestId) return;
      resultsEl.innerHTML = '';
      setStatus(T('search_failed', { msg: e.message }), true);
    }
  }

  function renderResults(results, terms, metas, limit) {
    if (!results.length) {
      resultsEl.innerHTML = '';
      setStatus(T('no_hits'));
      return;
    }
    setStatus(results.length >= limit
      ? T('first_hits', { n: results.length })
      : T('hits', { n: results.length }));

    // Show filtered fields and the field used for sorting.
    const filteredKeys = metas.map(function (m) { return m.key.toLowerCase(); });
    if (sortBy.indexOf('field:') === 0) filteredKeys.push(sortBy.slice(6).toLowerCase());
    resultsEl.innerHTML = results.map(function (r) {
      const folder = r.slug.indexOf('/') === -1 ? '' : r.slug.slice(0, r.slug.lastIndexOf('/'));
      const dates = [
        r.created ? T('created', { date: formatDate(r.created) }) : '',
        r.modified ? T('modified', { date: formatDate(r.modified) }) : '',
      ].filter(Boolean).join(' · ');
      const meta = r.frontmatter
        .filter(function (f) { return filteredKeys.indexOf(f.key.toLowerCase()) !== -1; })
        .map(function (f) { return '<span><b>' + esc(f.key) + '</b>' + highlight(f.value, metas.filter(function (m) { return m.key.toLowerCase() === f.key.toLowerCase() && m.value; }).map(function (m) { return m.value; })) + '</span>'; })
        .join('');
      const tagButtons = r.tags.map(function (t) {
        return '<button type="button" class="tag" data-tag="' + esc(t) + '" title="' + esc(T('add_as_filter')) + '">#' + esc(t) + '</button>';
      }).join('');
      return '<li class="find-result">' +
        '<a class="find-result-title" href="' + esc(noteHref(r.slug)) + '">' + highlight(r.title, terms) + '</a>' +
        ((folder || dates) ? '<span class="find-result-path">' + esc([folder, dates].filter(Boolean).join(' · ')) + '</span>' : '') +
        (r.excerpt ? '<p class="find-result-excerpt">' + highlight(r.excerpt, terms) + '</p>' : '') +
        (meta ? '<div class="find-result-meta">' + meta + '</div>' : '') +
        (tagButtons ? '<div class="find-result-tags">' + tagButtons + '</div>' : '') +
        '</li>';
    }).join('');
  }

  resultsEl.addEventListener('click', function (e) {
    const btn = e.target.closest('button[data-tag]');
    if (btn) addTag(btn.dataset.tag);
  });

  // ── Wiring ─────────────────────────────────────────────────────────────────
  form.addEventListener('submit', function (e) { e.preventDefault(); runSearch(); });
  textInput.addEventListener('input', scheduleSearch);
  limitSelect.addEventListener('change', runSearch);
  document.getElementById('find-reset').addEventListener('click', function () {
    textInput.value = '';
    tags = [];
    renderTags();
    metaRows.innerHTML = '';
    limitSelect.value = '50';
    sortBy = 'name';
    sortDir = null;
    renderSort();
    runSearch();
    textInput.focus();
  });

  readUrl();
  loadFacets();
  runSearch();
  if (!textInput.value) textInput.focus();
})();
