/* panzoom.js — pan & zoom shared by the canvas viewer (canvas.js) and the Excalidraw
   drawing page (excalidraw-embed.js), modelled on Obsidian: scroll or drag to pan,
   Ctrl + scroll or pinch to zoom around the pointer, + / − / 0 and arrow keys, the
   buttons of templates/viewer_controls.html and full screen. Until the reader moves
   the view it keeps fitting the content; afterwards a resize keeps the centre.

   PanZoom(viewport, world, {
     bounds()          → { x, y, w, h } of the content in world coordinates
     margin            room around the content when fitting (default 40)
     minScale, maxScale, fitMax (largest scale "fit" uses, default 1)
     controls          element with [data-act] buttons (zoom-in, zoom-out, fit, fullscreen)
     zoomLabel         element that shows the zoom level
     onChange(view)    called with { scale, tx, ty } after every change
     scrolls(target, dy)  true if a wheel event should scroll that element instead
     ignore(event)     true if a press should not start panning
   }) → { fit, zoomAt, view } */
(function () {
  'use strict';

  window.PanZoom = function (viewport, world, opts) {
    const o = Object.assign({ margin: 40, minScale: 0.1, maxScale: 3, fitMax: 1 }, opts || {});
    const view = { scale: 1, tx: 0, ty: 0 };
    let touched = false;

    world.style.transformOrigin = '0 0';

    function apply() {
      world.style.transform = 'translate(' + view.tx + 'px,' + view.ty + 'px) scale(' + view.scale + ')';
      if (o.zoomLabel) o.zoomLabel.textContent = Math.round(view.scale * 100) + ' %';
      if (o.onChange) o.onChange(view);
    }
    function zoomAt(factor, cx, cy) {
      const next = Math.min(o.maxScale, Math.max(o.minScale, view.scale * factor));
      view.tx = cx - (cx - view.tx) * (next / view.scale);
      view.ty = cy - (cy - view.ty) * (next / view.scale);
      view.scale = next;
      apply();
    }
    function fit() {
      const b = o.bounds();
      const w = viewport.clientWidth, h = viewport.clientHeight;
      if (!w || !h || !b.w || !b.h) return;
      const fitScale = Math.min(w / (b.w + 2 * o.margin), h / (b.h + 2 * o.margin));
      view.scale = Math.min(o.fitMax, o.maxScale, Math.max(o.minScale, fitScale));
      view.tx = (w - b.w * view.scale) / 2 - b.x * view.scale;
      view.ty = (h - b.h * view.scale) / 2 - b.y * view.scale;
      apply();
    }
    function center() {
      return [viewport.clientWidth / 2, viewport.clientHeight / 2];
    }
    function pan(dx, dy) {
      view.tx += dx;
      view.ty += dy;
      apply();
    }

    // ── Wheel ────────────────────────────────────────────────────────────────
    viewport.addEventListener('wheel', function (e) {
      touched = true;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const r = viewport.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
        return;
      }
      if (o.scrolls && o.scrolls(e.target, e.deltaY)) return;
      e.preventDefault();
      // Shift + wheel scrolls sideways on mice without a horizontal wheel.
      if (e.shiftKey && !e.deltaX) pan(-e.deltaY, 0);
      else pan(-e.deltaX, -e.deltaY);
    }, { passive: false });

    // ── Drag to pan (mouse, pen, one finger); two fingers pinch-zoom ─────────
    const pointers = new Map();
    let moved = false, pinchDist = 0;
    viewport.addEventListener('pointerdown', function (e) {
      if (e.button !== 0) return;
      if (e.target.closest('input, select, textarea, button, [contenteditable]')) return;
      if (o.ignore && o.ignore(e)) return;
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
        touched = true;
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
      pan(dx, dy);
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

    // ── Keyboard ─────────────────────────────────────────────────────────────
    viewport.addEventListener('keydown', function (e) {
      if (e.target !== viewport) return;
      const step = 60;
      const c = center();
      switch (e.key) {
        case '+': case '=': zoomAt(1.2, c[0], c[1]); break;
        case '-': zoomAt(1 / 1.2, c[0], c[1]); break;
        case '0': fit(); break;
        case 'ArrowLeft': pan(step, 0); break;
        case 'ArrowRight': pan(-step, 0); break;
        case 'ArrowUp': pan(0, step); break;
        case 'ArrowDown': pan(0, -step); break;
        default: return;
      }
      touched = true;
      e.preventDefault();
    });

    // ── Buttons and full screen ──────────────────────────────────────────────
    // Real full screen where the browser allows it; otherwise (iPhone Safari, embedded
    // views) the viewer fills the window instead.
    const app = viewport.parentElement;
    const fsButton = o.controls && o.controls.querySelector('[data-act="fullscreen"]');
    let filling = false;
    function nativeFullscreen() {
      return (document.fullscreenElement || document.webkitFullscreenElement) === app;
    }
    function updateFullscreen() {
      const on = filling || nativeFullscreen();
      app.classList.toggle('is-fullscreen', on);
      document.documentElement.classList.toggle('viewer-filling', filling);
      if (fsButton) fsButton.setAttribute('aria-pressed', String(on));
      viewport.focus({ preventScroll: true });
    }
    function fillWindow(on) {
      filling = on;
      updateFullscreen();
    }
    function toggleFullscreen() {
      if (filling) return fillWindow(false);
      if (nativeFullscreen()) return (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      const request = app.requestFullscreen || app.webkitRequestFullscreen;
      if (!request) return fillWindow(true);
      try {
        const p = request.call(app);
        if (p && p.catch) p.catch(function () { fillWindow(true); });
      } catch (err) {
        fillWindow(true);
      }
    }
    ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (type) {
      document.addEventListener(type, updateFullscreen);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && filling) fillWindow(false);
    });

    if (o.controls) {
      o.controls.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          const c = center();
          switch (btn.dataset.act) {
            case 'zoom-in': touched = true; zoomAt(1.25, c[0], c[1]); break;
            case 'zoom-out': touched = true; zoomAt(1 / 1.25, c[0], c[1]); break;
            case 'fit': touched = false; fit(); break;
            case 'fullscreen': toggleFullscreen(); break;
          }
        });
      });
    }

    // ── Size changes (layout settling, sidebars, full screen) ───────────────
    let size = [viewport.clientWidth, viewport.clientHeight];
    function resized() {
      const w = viewport.clientWidth, h = viewport.clientHeight;
      if (w === size[0] && h === size[1]) return;
      if (!touched) fit();
      else pan((w - size[0]) / 2, (h - size[1]) / 2); // keep what was in the middle there
      size = [w, h];
    }
    if (window.ResizeObserver) new ResizeObserver(resized).observe(viewport);
    else window.addEventListener('resize', resized);

    fit();
    return { fit: fit, zoomAt: zoomAt, view: view };
  };
})();
