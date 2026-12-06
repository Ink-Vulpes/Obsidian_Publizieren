/* advanced-search.js — /search page: full text + tag + metadata filters via GraphQL `search_notes`.
   The current search is mirrored in the URL (?q=…&tag=…&meta=key=value&limit=…) so it can be shared. */
(function () {
  const form = document.getElementById('adv-search');
  if (!form) return;

  const textInput = document.getElementById('adv-text');
  const tagBox = document.getElementById('adv-tags');
  const tagInput = document.getElementById('adv-tag-input');
  const metaRows = document.getElementById('adv-meta-rows');
  const limitSelect = document.getElementById('adv-limit');
  const statusEl = document.getElementById('adv-status');
  const resultsEl = document.getElementById('adv-results');

  const SEARCH_QUERY = `query($text:String,$tags:[String!],$metadata:[MetadataFilterInput!],$limit:Int){
    search_notes(text:$text,tags:$tags,metadata:$metadata,limit:$limit){slug title tags excerpt frontmatter{key value}}}`;
  const FACETS_QUERY = '{search_facets{tags{name count} metadata_keys{name count}}}';
  const ICON_X = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

  let tags = [];
  let requestId = 0;
  let debounceTimer = null;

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

  // ── Tag chips ──────────────────────────────────────────────────────────────
  function normalizeTag(t) { return t.trim().replace(/^#/, '').trim(); }

  function addTag(raw, search) {
    const tag = normalizeTag(raw);
    if (!tag || tags.some(function (t) { return t.toLowerCase() === tag.toLowerCase(); })) return;
    tags.push(tag);
    renderTags();
    if (search !== false) runSearch();
  }

  function removeTag(tag) {
    tags = tags.filter(function (t) { return t !== tag; });
    renderTags();
    runSearch();
  }

  function renderTags() {
    tagBox.querySelectorAll('.adv-chip').forEach(function (c) { c.remove(); });
    tags.forEach(function (tag) {
      const chip = document.createElement('span');
      chip.className = 'adv-chip';
      chip.innerHTML = '#' + esc(tag) + '<button type="button" aria-label="Tag ' + esc(tag) + ' entfernen">' + ICON_X + '</button>';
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
    const opts = document.getElementById('adv-tag-list').options;
    if (e.inputType === 'insertReplacementText' || Array.prototype.some.call(opts, function (o) { return o.value === tagInput.value; })) {
      addTag(tagInput.value);
      tagInput.value = '';
    }
  });
  tagBox.addEventListener('click', function (e) { if (e.target === tagBox) tagInput.focus(); });

  // ── Metadata conditions ────────────────────────────────────────────────────
  function addMetaRow(key, value, focus) {
    const row = document.createElement('div');
    row.className = 'adv-meta-row';
    row.innerHTML =
      '<input type="text" class="adv-meta-key" list="adv-key-list" placeholder="Feld, z. B. kategorien" aria-label="Metadaten-Feld">' +
      '<input type="text" class="adv-meta-value" placeholder="enthält … (leer = Feld vorhanden)" aria-label="Wert enthält">' +
      '<button type="button" class="adv-meta-remove" aria-label="Bedingung entfernen" title="Bedingung entfernen">' + ICON_X + '</button>';
    row.querySelector('.adv-meta-key').value = key || '';
    row.querySelector('.adv-meta-value').value = value || '';
    row.querySelector('.adv-meta-remove').addEventListener('click', function () {
      row.remove();
      markActiveFacets();
      runSearch();
    });
    row.querySelectorAll('input').forEach(function (input) {
      input.addEventListener('input', scheduleSearch);
    });
    metaRows.appendChild(row);
    if (focus) row.querySelector(key ? '.adv-meta-value' : '.adv-meta-key').focus();
    markActiveFacets();
  }

  function metaFilters() {
    return Array.prototype.map.call(metaRows.querySelectorAll('.adv-meta-row'), function (row) {
      return {
        key: row.querySelector('.adv-meta-key').value.trim(),
        value: row.querySelector('.adv-meta-value').value.trim(),
      };
    }).filter(function (f) { return f.key; });
  }

  document.getElementById('adv-add-meta').addEventListener('click', function () { addMetaRow('', '', true); });

  // ── Facets (suggestions + sidebar) ─────────────────────────────────────────
  function renderFacetList(containerId, items, onPick, kind) {
    const box = document.getElementById(containerId);
    box.innerHTML = '';
    if (!items.length) {
      box.innerHTML = '<span class="facet-empty">Keine vorhanden</span>';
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
    const activeTags = tags.map(function (t) { return t.toLowerCase(); });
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
      document.getElementById('adv-tag-list').innerHTML = f.tags.map(function (t) { return '<option value="' + esc(t.name) + '">'; }).join('');
      document.getElementById('adv-key-list').innerHTML = f.metadata_keys.map(function (k) { return '<option value="' + esc(k.name) + '">'; }).join('');
      renderFacetList('facet-tags', f.tags, function (name) { addTag(name); }, 'tag');
      renderFacetList('facet-keys', f.metadata_keys, function (name) {
        const existing = Array.prototype.find.call(metaRows.querySelectorAll('.adv-meta-key'), function (i) { return i.value.toLowerCase() === name.toLowerCase(); });
        if (existing) { existing.closest('.adv-meta-row').querySelector('.adv-meta-value').focus(); return; }
        addMetaRow(name, '', true);
        runSearch();
      }, 'key');
    } catch (e) {
      ['facet-tags', 'facet-keys'].forEach(function (id) {
        document.getElementById(id).innerHTML = '<span class="facet-empty">Konnte nicht geladen werden</span>';
      });
    }
  }

  // ── URL state ──────────────────────────────────────────────────────────────
  function readUrl() {
    const p = new URLSearchParams(location.search);
    textInput.value = p.get('q') || '';
    tags = [];
    p.getAll('tag').forEach(function (t) { addTag(t, false); });
    metaRows.innerHTML = '';
    p.getAll('meta').forEach(function (m) {
      const i = m.indexOf('=');
      addMetaRow(i === -1 ? m : m.slice(0, i), i === -1 ? '' : m.slice(i + 1), false);
    });
    const limit = p.get('limit');
    if (limit && limitSelect.querySelector('option[value="' + limit + '"]')) limitSelect.value = limit;
  }

  function writeUrl(text, metas) {
    const p = new URLSearchParams();
    if (text) p.set('q', text);
    tags.forEach(function (t) { p.append('tag', t); });
    metas.forEach(function (m) { p.append('meta', m.value ? m.key + '=' + m.value : m.key); });
    if (limitSelect.value !== '50') p.set('limit', limitSelect.value);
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
      setStatus('Geben Sie einen Suchbegriff ein oder wählen Sie einen Filter.');
      return;
    }

    const id = ++requestId;
    setStatus('Suche läuft…');
    try {
      const data = await graphqlRequest(SEARCH_QUERY, {
        text: text || null,
        tags: tags.length ? tags : null,
        metadata: metas.length ? metas.map(function (m) { return { key: m.key, value: m.value || null }; }) : null,
        limit: limit,
      });
      if (id !== requestId) return; // a newer search is already running
      renderResults(data.search_notes, searchTerms(text), metas, limit);
    } catch (e) {
      if (id !== requestId) return;
      resultsEl.innerHTML = '';
      setStatus('Die Suche ist fehlgeschlagen: ' + e.message, true);
    }
  }

  function renderResults(results, terms, metas, limit) {
    if (!results.length) {
      resultsEl.innerHTML = '';
      setStatus('Keine Treffer.');
      return;
    }
    setStatus(results.length >= limit
      ? 'Die ersten ' + results.length + ' Treffer – für mehr das Limit erhöhen.'
      : results.length + ' Treffer');

    const filteredKeys = metas.map(function (m) { return m.key.toLowerCase(); });
    resultsEl.innerHTML = results.map(function (r) {
      const folder = r.slug.indexOf('/') === -1 ? '' : r.slug.slice(0, r.slug.lastIndexOf('/'));
      const meta = r.frontmatter
        .filter(function (f) { return filteredKeys.indexOf(f.key.toLowerCase()) !== -1; })
        .map(function (f) { return '<span><b>' + esc(f.key) + '</b>' + highlight(f.value, metas.filter(function (m) { return m.key.toLowerCase() === f.key.toLowerCase() && m.value; }).map(function (m) { return m.value; })) + '</span>'; })
        .join('');
      const tagButtons = r.tags.map(function (t) {
        return '<button type="button" class="tag" data-tag="' + esc(t) + '" title="Als Filter hinzufügen">#' + esc(t) + '</button>';
      }).join('');
      return '<li class="adv-result">' +
        '<a class="adv-result-title" href="' + esc(noteHref(r.slug)) + '">' + highlight(r.title, terms) + '</a>' +
        (folder ? '<span class="adv-result-path">' + esc(folder) + '</span>' : '') +
        (r.excerpt ? '<p class="adv-result-excerpt">' + highlight(r.excerpt, terms) + '</p>' : '') +
        (meta ? '<div class="adv-result-meta">' + meta + '</div>' : '') +
        (tagButtons ? '<div class="adv-result-tags">' + tagButtons + '</div>' : '') +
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
  document.getElementById('adv-reset').addEventListener('click', function () {
    textInput.value = '';
    tags = [];
    renderTags();
    metaRows.innerHTML = '';
    limitSelect.value = '50';
    runSearch();
    textInput.focus();
  });

  readUrl();
  loadFacets();
  runSearch();
  if (!textInput.value) textInput.focus();
})();
