// The agent's mouse and keyboard in a page of the sidebar browser. Nothing here
// moves the focus: not the one of the app, and not that of a page the person
// types in.
//
// Chromium gives a page the keyboard with every press of a mouse, pen or finger,
// also one sent through the debugger. So the press is made in the page itself,
// as events of its own; `isTrusted` is false for them. Keys and mouse moves are
// real ones and move no focus. Keys do not go through the debugger: that types
// where the focus is, not in the page.

/** The answer, or null when it takes longer or fails. */
export const within = (ms, promise) => {
  let timer
  return Promise.race([Promise.resolve(promise).catch(() => null), new Promise((resolve) => (timer = setTimeout(resolve, ms, null)))]).finally(() => clearTimeout(timer))
}

const KEYS = {
  enter: 'Return',
  return: 'Return',
  tab: 'Tab',
  escape: 'Escape',
  esc: 'Escape',
  backspace: 'Backspace',
  delete: 'Delete',
  arrowup: 'Up',
  up: 'Up',
  arrowdown: 'Down',
  down: 'Down',
  arrowleft: 'Left',
  left: 'Left',
  arrowright: 'Right',
  right: 'Right',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  home: 'Home',
  end: 'End',
  space: 'Space',
}
/** What these keys type. Without it Enter sends no form. */
const TYPES = { Return: '\r', Space: ' ' }
/** What Cmd with a letter does on a Mac, where the page itself does not know. */
const MAC_EDITS = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo' }

/** The key as sendInputEvent wants it; null when there is no such key. */
export const keyEvent = (name, modifiers = [], mac = process.platform === 'darwin') => {
  const lower = name.toLowerCase()
  const keyCode = KEYS[lower] ?? (name.length === 1 ? name.toUpperCase() : null)
  if (!keyCode) return null
  const plain = !modifiers.some((one) => one !== 'shift')
  return { keyCode, modifiers, types: plain ? (TYPES[keyCode] ?? null) : null, edit: (mac && modifiers.includes('meta') && MAC_EDITS[lower]) || null }
}

/**
 * Runs in a frame: what a click at this point does there. Answers which frame
 * inside has to go on, and where, when the point is on one; `closed` when the
 * element keeps its inside to itself, which is `root` the second time; and a
 * `note` for the agent where a click does something else than expected.
 */
export async function pressAt(x, y, root) {
  const hit = () => {
    let el = (root ?? document).elementFromPoint(x, y)
    for (;;) {
      const inner = el?.shadowRoot?.elementFromPoint(x, y)
      if (!inner || inner === el) return el
      el = inner
    }
  }
  const el = hit()
  if (!el) return null
  if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
    const box = el.getBoundingClientRect()
    const style = getComputedStyle(el)
    const scale = box.width / el.offsetWidth || 1
    let frame = 0
    while (frame < window.length && window[frame] !== el.contentWindow) frame++
    return {
      frame,
      x: (x - box.left) / scale - el.clientLeft - parseFloat(style.paddingLeft || 0),
      y: (y - box.top) / scale - el.clientTop - parseFloat(style.paddingTop || 0),
    }
  }
  if (root === undefined && !el.shadowRoot && /-|^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(el.localName)) return { closed: true }
  const up = (node) => node.parentElement ?? node.getRootNode().host ?? null
  const fire = (target, type, Type, more) =>
    target.dispatchEvent(new Type(type, { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: window.screenX + x, screenY: window.screenY + y, button: 0, ...more }))
  const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true }
  const off = el.closest('button:disabled, input:disabled, select:disabled, textarea:disabled')

  const compatible = fire(el, 'pointerdown', PointerEvent, { ...pointer, buttons: 1, pressure: 0.5 })
  if (!off && (!compatible || fire(el, 'mousedown', MouseEvent, { buttons: 1, detail: 1 }))) {
    const before = document.activeElement
    let at = el
    for (; at; at = up(at)) {
      at.focus?.({ preventScroll: true })
      if (at.getRootNode().activeElement === at) break
    }
    if (!at) before?.blur?.()
    const caret = document.caretPositionFromPoint?.(x, y)
    try {
      if (caret?.offsetNode === el && 'setSelectionRange' in el) el.setSelectionRange(caret.offset, caret.offset)
      else if (caret && el.isContentEditable) getSelection().collapse(caret.offsetNode, caret.offset)
    } catch {
      /* a field without a caret, such as a checkbox */
    }
  }
  // The page draws what the press changed before the button goes up.
  const slider = !off && el.type === 'range' && el.localName === 'input'
  const value = el.value
  if (slider) {
    const box = el.getBoundingClientRect()
    const tall = box.height > box.width
    // The middle of the handle, about 16 px wide, goes where the click is.
    let part = tall ? (y - box.top - 8) / (box.height - 16) : (x - box.left - 8) / (box.width - 16)
    if (getComputedStyle(el).direction === 'rtl') part = 1 - part
    const [min, max] = [Number(el.min || 0), Number(el.max || 100)]
    // As the browser sets it: React does not notice a value set on the element.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, min + Math.max(0, Math.min(1, part)) * (max - min))
    if (el.value !== value) el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  }
  await new Promise((resolve) => setTimeout(resolve, 10))
  const end = hit() ?? el
  fire(end, 'pointerup', PointerEvent, pointer)
  for (let node = el; node; node = up(node)) if (node.hasPointerCapture?.(1)) node.releasePointerCapture(1)
  // What a real press outside closes: popovers it is not in or from, and a dialog that allows it.
  const kept = new Set()
  const openers = [...document.querySelectorAll('[popovertarget]')]
  for (let node = el, seen = new Set(); node && !seen.has(node); ) {
    seen.add(node)
    if (node.popover) kept.add(node)
    if (node.popoverTargetElement) kept.add(node.popoverTargetElement)
    node = (node.popover && openers.find((one) => one.popoverTargetElement === node && !node.contains(one))) || up(node)
  }
  // Closing one closes those opened from it as well.
  for (const open of document.querySelectorAll(':popover-open')) if (open.popover !== 'manual' && !kept.has(open) && open.matches(':popover-open')) open.hidePopover()
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
  if (dialog?.closedBy === 'any' && !kept.size) {
    const box = dialog.getBoundingClientRect()
    if (el === dialog ? x < box.left || x > box.right || y < box.top || y > box.bottom : !dialog.contains(el)) dialog.requestClose()
  }
  if (off) return null
  if (compatible) fire(end, 'mouseup', MouseEvent, { detail: 1 })
  let target = el
  while (target && !target.contains(end)) target = up(target)
  if (slider && el.value !== value) el.dispatchEvent(new Event('change', { bubbles: true }))
  if (target?.isConnected) fire(target, 'click', PointerEvent, { ...pointer, detail: 1 })
  if (slider) return { note: `The slider is at ${el.value} now. The arrow keys move it: web_press with its selector.` }
  if (el instanceof HTMLMediaElement && el.controls) return { note: 'The controls of the player do not take a click. Use play(), pause() or currentTime of the element with web_eval.' }
  return null
}

/**
 * Tab after the last field would go on in the app. A stop before and after the
 * page's own ones keeps it here: from the end it starts again at the other side.
 * They stay until the page had the key, which can be later than a script sent
 * after it: `seen` says so.
 */
const STOPS = `(() => {
  for (const old of window.__sircodeStops ?? []) old.remove();
  const stop = () => {
    const el = document.createElement('span');
    el.tabIndex = 0;
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    return el;
  };
  const stops = (window.__sircodeStops = [stop(), stop()]);
  stops.watch = () => {
    stops.seen = new Promise((resolve) => {
      const heard = new AbortController();
      const done = () => { heard.abort(); resolve(true) };
      addEventListener('keyup', done, { capture: true, signal: heard.signal });
      // Into a frame, where the key goes up then.
      addEventListener('blur', (event) => event.target === window && done(), { signal: heard.signal });
    });
  };
  stops.watch();
  document.documentElement.prepend(stops[0]);
  document.documentElement.append(stops[1]);
})()`
const atStop = (back) => `(() => {
  const stops = window.__sircodeStops ?? [];
  if (!stops.includes(document.activeElement)) return false;
  stops.watch();
  stops[${back ? 1 : 0}].focus({ preventScroll: true });
  return true;
})()`
const NO_STOPS = `(() => {
  for (const stop of window.__sircodeStops ?? []) stop.remove();
  delete window.__sircodeStops;
})()`

/** The frame inside that has the focus of its page, -1 without one. */
const INNER = `(() => {
  const at = document.activeElement;
  for (let i = 0; i < window.length; i++) if (at?.contentWindow && window[i] === at.contentWindow) return i;
  return -1;
})()`
/** Until the page had what was sent. One that hangs does not answer. */
const arrived = (contents) => within(500, contents.executeJavaScript('0'))
const press = async (contents, { keyCode, modifiers, types, edit }) => {
  for (const event of [{ type: 'keyDown', keyCode }, ...(types ? [{ type: 'char', keyCode: types }] : []), { type: 'keyUp', keyCode }]) contents.sendInputEvent({ ...event, modifiers })
  if (edit) contents[edit]()
  await arrived(contents)
}

/** A click inside an element that lets no script of the page in, through the debugger. Null when there is no such inside. */
const pressClosed = async (contents, { x, y }) => {
  const send = (method, params) => contents.debugger.sendCommand(method, params)
  try {
    const { result: host } = await send('Runtime.evaluate', { expression: `document.elementFromPoint(${x}, ${y})` })
    const { node } = await send('DOM.describeNode', { objectId: host.objectId })
    if (!node.shadowRoots?.length) return null
    const { object } = await send('DOM.resolveNode', { backendNodeId: node.shadowRoots[0].backendNodeId })
    const { result } = await within(5000, send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: `function () { return (${pressAt})(${x}, ${y}, this) }`, userGesture: true, awaitPromise: true, returnByValue: true }))
    return result.value ?? {}
  } catch {
    return null
  }
}

export const webInput = {
  /** A click, also on what is inside a frame. Answers what the agent has to know about it, or nothing. */
  async click(contents, x, y) {
    // The real mouse goes there first, for what shows only under it.
    contents.sendInputEvent({ type: 'mouseMove', x, y })
    await arrived(contents)
    // A press that leaves the page gets no answer from it.
    let left
    const gone = new Promise((resolve) => contents.once('did-navigate', (left = () => resolve(null))))
    const press = (frame, at, root) => within(5000, Promise.race([gone, frame.executeJavaScript(`(${pressAt})(${at.x}, ${at.y}${root ?? ''})`, true)]))
    try {
      let at = { x, y }
      let frame = contents.mainFrame
      for (;;) {
        let done = await press(frame, at)
        if (done?.closed) done = (frame === contents.mainFrame && (await pressClosed(contents, at))) || (await press(frame, at, ', null'))
        if (!(done?.frame >= 0)) return done?.note ?? ''
        at = done
        frame = frame.frames[done.frame]
        if (!frame) return ''
      }
    } finally {
      contents.removeListener('did-navigate', left)
    }
  },
  /** Types a text over what is selected. */
  async text(contents, text) {
    let frame = contents.mainFrame
    for (let inner = frame; inner; inner = inner.frames[await within(1000, inner.executeJavaScript(INNER))]) frame = inner
    // insertText reaches no frame of another site: the page crashes.
    await within(5000, frame === contents.mainFrame ? contents.insertText(text) : frame.executeJavaScript(`document.execCommand('insertText', false, ${JSON.stringify(text)})`))
    await arrived(contents)
  },
  async key(contents, event) {
    if (event.keyCode !== 'Tab') return await press(contents, event)
    const tab = async () => {
      await press(contents, event)
      return await within(500, contents.executeJavaScript('window.__sircodeStops?.seen'))
    }
    await within(500, contents.executeJavaScript(STOPS))
    if (!(await tab())) return
    if ((await within(500, contents.executeJavaScript(atStop(event.modifiers.includes('shift'))))) && !(await tab())) return
    await within(500, contents.executeJavaScript(NO_STOPS))
  },
}
