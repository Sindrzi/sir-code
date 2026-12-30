// The picker that runs inside a page or a preview frame.
//
// It is intentionally self-contained: remote pages have no preload and no
// access to the app, so the script only paints an overlay and leaves its result
// on the page. The main process reads that result and the app shows the comment
// box in its own sidebar.

export const INSTALL_ANNOTATION = `(() => {
  if (window.__sircodeAnnotationInstalled) return;
  window.__sircodeAnnotationInstalled = true;
  const ID = '__sircode_annotation_layer';
  let active = false;
  let cleanups = [];

  const escape = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const page = () => ({ url: location.href, title: document.title || '' });
  const viewport = () => ({ width: innerWidth, height: innerHeight });

  const selectorFor = (element, depth = 0) => {
    if (!element || element.nodeType !== 1) return '';
    if (element.id) return '#' + (window.CSS && CSS.escape ? CSS.escape(element.id) : element.id);
    const tag = element.tagName.toLowerCase();
    const classes = [...element.classList].filter((name) => /^[A-Za-z_][\\w-]*$/.test(name)).slice(0, 3);
    const base = tag + classes.map((name) => '.' + (window.CSS && CSS.escape ? CSS.escape(name) : name)).join('');
    try {
      if (document.querySelectorAll(base).length === 1) return base;
    } catch { /* a class name may not be a valid selector */ }
    if (depth < 4 && element.parentElement && element.parentElement !== document.documentElement) {
      const same = [...element.parentElement.children].filter((node) => node.tagName === element.tagName);
      if (same.length > 1) return selectorFor(element.parentElement, depth + 1) + ' > ' + tag + ':nth-of-type(' + (same.indexOf(element) + 1) + ')';
    }
    return base || tag;
  };

  const nameFor = (element) => {
    const direct = element.getAttribute('aria-label') || element.getAttribute('alt') || element.getAttribute('placeholder') || element.getAttribute('title');
    if (direct) return direct.trim().slice(0, 160);
    if (element.id) {
      const label = document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(element.id) : element.id) + '"]');
      if (label && label.textContent) return label.textContent.trim().slice(0, 160);
    }
    const wrapping = element.closest && element.closest('label');
    if (wrapping && wrapping.textContent) return wrapping.textContent.trim().slice(0, 160);
    return String(element.innerText || element.value || '').replace(/\\s+/g, ' ').trim().slice(0, 160);
  };

  const roleFor = (element) => {
    const explicit = element.getAttribute('role');
    if (explicit) return explicit;
    const tag = element.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'img') return 'image';
    if (tag === 'input') {
      const type = (element.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'button' || type === 'submit' || type === 'reset') return 'button';
      return 'textbox';
    }
    return 'generic';
  };

  const focusable = (element) => {
    if (element.tabIndex >= 0) return true;
    return ['a', 'button', 'input', 'select', 'textarea', 'summary'].includes(element.tagName.toLowerCase()) && !element.disabled;
  };

  const details = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const margin = [style.marginTop, style.marginRight, style.marginBottom, style.marginLeft].join(' ');
    const padding = [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(' ');
    return {
      kind: 'element',
      selector: selectorFor(element),
      tag: element.tagName.toLowerCase(),
      rect: { x: rect.left, y: rect.top, width: rect.width, height: rect.height },
      viewport: viewport(),
      page: page(),
      parent: element.parentElement ? selectorFor(element.parentElement) : '',
      html: String(element.outerHTML || '').slice(0, 1800),
      text: String(element.innerText || element.value || '').replace(/\\s+/g, ' ').trim().slice(0, 500),
      accessibility: { name: nameFor(element), role: roleFor(element), focusable: focusable(element) },
      box: { margin, padding },
    };
  };

  const root = () => {
    const layer = document.createElement('div');
    layer.id = ID;
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483645;pointer-events:none;font-family:Inter,ui-sans-serif,system-ui,-apple-system,sans-serif;';
    document.documentElement.appendChild(layer);
    return layer;
  };

  const tip = (layer) => {
    const panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;box-sizing:border-box;max-width:340px;min-width:190px;padding:10px 12px;border-radius:8px;background:#171614;color:#f4efe5;border:1px solid #3b3832;box-shadow:0 8px 24px rgba(0,0,0,.32);font-size:11px;line-height:1.45;pointer-events:none;';
    layer.appendChild(panel);
    return panel;
  };

  const box = (layer, color) => {
    const node = document.createElement('div');
    node.style.cssText = 'position:fixed;box-sizing:border-box;pointer-events:none;border:1.5px solid ' + color + ';background:rgba(77,140,255,.16);border-radius:2px;';
    layer.appendChild(node);
    return node;
  };

  const finish = () => {
    active = false;
    for (const remove of cleanups.splice(0)) {
      try { remove(); } catch { /* the page may be going away */ }
    }
    document.getElementById(ID)?.remove();
  };

  const cancel = () => {
    window.__sircodeAnnotation = { cancelled: true };
    finish();
  };

  const startElement = () => {
    active = true;
    const layer = root();
    const marginBox = box(layer, 'rgba(116,190,111,.95)');
    marginBox.style.background = 'rgba(116,190,111,.13)';
    const targetBox = box(layer, '#4d8cff');
    const panel = tip(layer);
    let target = null;

    const place = (element) => {
      if (!element || element === layer || layer.contains(element)) return;
      target = element;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const mt = parseFloat(style.marginTop) || 0;
      const mr = parseFloat(style.marginRight) || 0;
      const mb = parseFloat(style.marginBottom) || 0;
      const ml = parseFloat(style.marginLeft) || 0;
      for (const [node, left, top, width, height] of [
        [marginBox, rect.left - ml, rect.top - mt, rect.width + ml + mr, rect.height + mt + mb],
        [targetBox, rect.left, rect.top, rect.width, rect.height],
      ]) {
        node.style.left = clamp(left, 0, innerWidth) + 'px';
        node.style.top = clamp(top, 0, innerHeight) + 'px';
        node.style.width = Math.max(0, Math.min(width, innerWidth - left)) + 'px';
        node.style.height = Math.max(0, Math.min(height, innerHeight - top)) + 'px';
      }
      const selector = selectorFor(element);
      const name = nameFor(element) || '—';
      const role = roleFor(element);
      const focus = focusable(element);
      panel.innerHTML = '<div style="font-weight:600;font-size:12px;color:#fff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escape(selector || element.tagName.toLowerCase()) + '</div>' +
        '<div style="color:#b8b1a4;margin-top:1px;">' + Math.round(rect.width) + ' × ' + Math.round(rect.height) + '</div>' +
        '<div style="height:1px;background:#34312b;margin:8px 0 6px;"></div>' +
        '<div style="font-size:9px;letter-spacing:.09em;color:#918a7d;text-transform:uppercase;">Accessibility</div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;margin-top:4px;"><span style="color:#918a7d;">Name</span><span style="color:#e6dfd2;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escape(name) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;"><span style="color:#918a7d;">Role</span><span style="color:#e6dfd2;">' + escape(role) + '</span></div>' +
        '<div style="display:flex;justify-content:space-between;gap:16px;"><span style="color:#918a7d;">Keyboard-focusable</span><span style="color:' + (focus ? '#8dd492' : '#918a7d') + ';">' + (focus ? '✓' : '—') + '</span></div>';
      const below = rect.bottom + 12;
      const top = below + 150 < innerHeight ? below : Math.max(8, rect.top - 158);
      panel.style.left = clamp(rect.left, 8, Math.max(8, innerWidth - 348)) + 'px';
      panel.style.top = top + 'px';
    };

    const onMove = (event) => place(document.elementFromPoint(event.clientX, event.clientY));
    const onClick = (event) => {
      if (!target) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      window.__sircodeAnnotation = details(target);
      finish();
    };
    const onKey = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    cleanups.push(
      () => document.removeEventListener('mousemove', onMove, true),
      () => document.removeEventListener('click', onClick, true),
      () => document.removeEventListener('keydown', onKey, true),
    );
  };

  const startRegion = (shape) => {
    active = true;
    const layer = root();
    layer.style.pointerEvents = 'auto';
    layer.style.cursor = 'crosshair';
    const targetBox = box(layer, '#4d8cff');
    targetBox.style.background = 'rgba(77,140,255,.18)';
    targetBox.style.display = 'none';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', innerWidth);
    svg.setAttribute('height', innerHeight);
    svg.style.cssText = 'position:fixed;inset:0;pointer-events:none;overflow:visible;';
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('fill', 'rgba(77,140,255,.16)');
    path.setAttribute('stroke', '#4d8cff');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-dasharray', '5 3');
    svg.appendChild(path);
    layer.appendChild(svg);
    let start = null;
    let points = [];

    const render = () => {
      if (!start || points.length < 2) return;
      if (shape === 'lasso') {
        path.setAttribute('d', points.map((point, index) => (index ? 'L' : 'M') + point.x + ' ' + point.y).join(' ') + ' Z');
        targetBox.style.display = 'none';
        return;
      }
      const left = Math.min(start.x, points[points.length - 1].x);
      const top = Math.min(start.y, points[points.length - 1].y);
      const width = Math.abs(points[points.length - 1].x - start.x);
      const height = Math.abs(points[points.length - 1].y - start.y);
      targetBox.style.display = 'block';
      targetBox.style.left = left + 'px';
      targetBox.style.top = top + 'px';
      targetBox.style.width = width + 'px';
      targetBox.style.height = height + 'px';
      path.setAttribute('d', '');
    };

    const down = (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      start = { x: event.clientX, y: event.clientY };
      points = [start];
      try { layer.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointers have no capture */ }
      render();
    };
    const move = (event) => {
      if (!start) return;
      event.preventDefault();
      points.push({ x: event.clientX, y: event.clientY });
      render();
    };
    const up = (event) => {
      if (!start) return;
      event.preventDefault();
      points.push({ x: event.clientX, y: event.clientY });
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      const width = Math.max(1, Math.max(...xs) - left);
      const height = Math.max(1, Math.max(...ys) - top);
      if (width < 6 || height < 6) { cancel(); return; }
      const center = document.elementFromPoint(left + width / 2, top + height / 2);
      window.__sircodeAnnotation = {
        kind: 'region',
        shape,
        rect: { x: left, y: top, width, height },
        points: shape === 'lasso' ? points.slice(0, 300) : undefined,
        viewport: viewport(),
        page: page(),
        nearby: center ? { selector: selectorFor(center), text: String(center.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300) } : null,
      };
      finish();
    };
    const key = (event) => {
      if (event.key === 'Escape') { event.preventDefault(); cancel(); }
    };
    layer.addEventListener('pointerdown', down);
    layer.addEventListener('pointermove', move);
    layer.addEventListener('pointerup', up);
    layer.addEventListener('pointercancel', cancel);
    document.addEventListener('keydown', key, true);
    cleanups.push(
      () => layer.removeEventListener('pointerdown', down),
      () => layer.removeEventListener('pointermove', move),
      () => layer.removeEventListener('pointerup', up),
      () => layer.removeEventListener('pointercancel', cancel),
      () => document.removeEventListener('keydown', key, true),
    );
  };

  window.__sircodeStartAnnotate = (mode) => {
    if (active) return false;
    if (mode === 'element') startElement();
    else if (mode === 'region' || mode === 'lasso') startRegion(mode);
    else return false;
    return true;
  };
  window.__sircodeStopAnnotate = () => {
    finish();
    window.__sircodeAnnotation = null;
  };
  window.__sircodeReadAnnotation = () => window.__sircodeAnnotation || null;

  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && event.shiftKey && String(event.key).toLowerCase() === 'c') {
      event.preventDefault();
      event.stopPropagation();
      window.__sircodeStartAnnotate('element');
    }
  }, true);
})()`

export const START_ANNOTATION = (mode) => `window.__sircodeStartAnnotate && window.__sircodeStartAnnotate(${JSON.stringify(mode)})`
export const READ_ANNOTATION = `window.__sircodeReadAnnotation ? window.__sircodeReadAnnotation() : null`
export const STOP_ANNOTATION = `window.__sircodeStopAnnotate && window.__sircodeStopAnnotate()`

export const installAnnotation = async (target) => {
  if (!target) return false
  try {
    await target.executeJavaScript(INSTALL_ANNOTATION, true)
    return true
  } catch {
    return false
  }
}
