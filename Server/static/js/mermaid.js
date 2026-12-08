// Mermaid diagrams: ```mermaid blocks arrive as <pre><code class="language-mermaid">
// (comrak, or DataviewJS output such as dv.paragraph("```mermaid …")) and are drawn
// here, as Obsidian does. The library is only loaded when a page has a diagram. The
// first pass runs after DataviewJS; blocks added later (canvas cards, clicks in
// scripts) are picked up too, and diagrams are redrawn when the colour theme changes.
(function () {
  'use strict';

  const MERMAID_URL = 'https://cdn.jsdelivr.net/npm/mermaid@11.4.1/dist/mermaid.esm.min.mjs';
  const SELECTOR = 'pre > code.language-mermaid';
  let loading = null;
  let counter = 0;
  let queue = Promise.resolve();

  function theme() {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'default' : 'dark';
  }

  function load() {
    if (!loading) {
      loading = import(MERMAID_URL).then(function (mod) { return mod.default; });
    }
    return loading;
  }

  /** Replace the code blocks under `root` with diagram containers that keep the source. */
  function collect(root) {
    const boxes = [];
    (root || document).querySelectorAll(SELECTOR).forEach(function (code) {
      const pre = code.parentElement;
      const box = document.createElement('div');
      box.className = 'mermaid-diagram';
      box.dataset.source = code.textContent;
      box.appendChild(pre.cloneNode(true)); // the source stays visible until the diagram is ready
      pre.replaceWith(box);
      boxes.push(box);
    });
    return boxes;
  }

  async function draw(mermaid, box) {
    const id = 'mermaid-' + (++counter);
    try {
      const out = await mermaid.render(id, box.dataset.source);
      box.innerHTML = out.svg;
      box.classList.remove('mermaid-error');
      if (out.bindFunctions) out.bindFunctions(box);
    } catch (e) {
      // Mermaid may leave its error graphic in <body>.
      const stray = document.getElementById('d' + id);
      if (stray) stray.remove();
      box.classList.add('mermaid-error');
      box.innerHTML = '';
      const msg = document.createElement('div');
      msg.className = 'mermaid-error-msg';
      msg.textContent = 'Mermaid: ' + String((e && e.message) || e).split('\n')[0];
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = box.dataset.source;
      pre.appendChild(code);
      box.append(msg, pre);
    }
  }

  // Renders run one after another: mermaid keeps global state while it draws.
  function render(boxes) {
    if (!boxes.length) return queue;
    queue = queue.then(function () {
      return load().then(async function (mermaid) {
        mermaid.initialize({
          startOnLoad: false,
          theme: theme(),
          securityLevel: 'strict',
          fontFamily: getComputedStyle(document.body).fontFamily,
        });
        for (const box of boxes) {
          if (box.isConnected) await draw(mermaid, box);
        }
      });
    }).catch(function (e) {
      console.error('Mermaid could not be loaded', e);
    });
    return queue;
  }

  window.renderMermaid = function (root) { return render(collect(root)); };

  // DataviewJS blocks (static/js/dataviewjs.js) may build diagrams from vault data, so the
  // first pass waits until they have run. A script that never finishes holds it up at most
  // DATAVIEW_WAIT_MS; anything it adds after that is still drawn by the observer below.
  const DATAVIEW_WAIT_MS = 15000;
  function dataviewDone() {
    if (!window.dataviewjsDone) return Promise.resolve();
    return Promise.race([
      Promise.resolve(window.dataviewjsDone).catch(function () {}),
      new Promise(function (resolve) { setTimeout(resolve, DATAVIEW_WAIT_MS); }),
    ]);
  }

  async function start() {
    await dataviewDone();
    render(collect(document));

    // Diagrams in content added later.
    let pending = false;
    new MutationObserver(function () {
      if (pending) return;
      pending = true;
      requestAnimationFrame(function () {
        pending = false;
        if (document.querySelector(SELECTOR)) render(collect(document));
      });
    }).observe(document.body, { childList: true, subtree: true });

    // Redraw in the new colours when the theme changes.
    let current = theme();
    new MutationObserver(function () {
      if (theme() === current) return;
      current = theme();
      render(Array.from(document.querySelectorAll('.mermaid-diagram')));
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
