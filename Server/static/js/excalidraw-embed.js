/* excalidraw-embed.js — renders Excalidraw drawings to SVG: embeds in notes
   (.excalidraw-embed[data-excalidraw]) and the standalone drawing page
   (#excalidraw-container + window.__EXCALIDRAW_RAW__). */
(function () {
  // 0.18+ knows the newer fonts (Excalifont = fontFamily 5, Nunito, Lilita One, …)
  // and inlines the used glyphs into the SVG. It is published as ES module only.
  const EXCALIDRAW_URL = 'https://esm.sh/@excalidraw/excalidraw@0.18.0';
  const LZ_STRING_URL = 'https://cdnjs.cloudflare.com/ajax/libs/lz-string/1.5.0/lz-string.min.js';

  const embeds = Array.from(document.querySelectorAll('.excalidraw-embed'));
  const pageContainer = document.getElementById('excalidraw-container');
  const pageData = pageContainer ? window.__EXCALIDRAW_RAW__ : null;
  if (!embeds.length && !pageData) return;

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      if (document.querySelector('script[src="' + src + '"]')) { resolve(); return; }
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = function () { reject(new Error('Failed to load ' + src)); };
      document.head.appendChild(s);
    });
  }

  function showError(container, msg) {
    container.innerHTML = '';
    const p = document.createElement('p');
    p.className = 'excalidraw-error';
    p.textContent = '⚠️ ' + msg;
    container.appendChild(p);
  }

  async function decode(raw) {
    if (!raw.compressed) return raw;
    if (typeof LZString === 'undefined') await loadScript(LZ_STRING_URL);
    const json = LZString.decompressFromBase64(raw.compressed);
    if (!json) throw new Error('Could not decompress drawing data.');
    return JSON.parse(json);
  }

  async function render(lib, container, raw) {
    const data = await decode(raw);
    if (!data.elements || !data.elements.length) throw new Error('No drawable elements found.');

    // Always light on white so drawings stay readable in both page themes.
    // The drawing's own appState is not spread in: it may carry a dark background.
    const svg = await lib.exportToSvg({
      elements: data.elements,
      appState: {
        exportWithDarkMode: false,
        exportBackground: true,
        viewBackgroundColor: '#ffffff',
        theme: 'light',
      },
      files: data.files || null,
    });

    svg.removeAttribute('filter');
    svg.style.width = '100%';
    svg.style.height = 'auto';
    svg.style.maxHeight = '75vh';
    svg.style.display = 'block';
    svg.style.borderRadius = '4px';

    container.style.background = '#ffffff';
    container.style.alignItems = 'unset';
    container.style.justifyContent = 'unset';
    container.innerHTML = '';
    container.appendChild(svg);
  }

  async function renderAll() {
    let lib;
    try {
      lib = await import(EXCALIDRAW_URL);
    } catch (e) {
      console.error('Excalidraw library failed to load', e);
      embeds.forEach(function (el) { showError(el, 'Excalidraw-Bibliothek konnte nicht geladen werden.'); });
      if (pageData) showError(pageContainer, 'Excalidraw-Bibliothek konnte nicht geladen werden.');
      return;
    }

    const jobs = embeds.map(function (el) {
      return { container: el, raw: function () { return JSON.parse(el.getAttribute('data-excalidraw')); } };
    });
    if (pageData) jobs.push({ container: pageContainer, raw: function () { return pageData; } });

    for (const job of jobs) {
      try {
        await render(lib, job.container, job.raw());
      } catch (e) {
        console.error('Excalidraw render error', e);
        showError(job.container, e.message);
      }
    }
    document.documentElement.dataset.excalidrawReady = '1';
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderAll);
  } else {
    renderAll();
  }
})();
