// Page side of Sir Code Browser Control.
//
// It only runs when the background worker injects it for a command. Nothing is
// watched in the background and no page data leaves the browser unless Sir Code
// asks for it. Actions are scheduled a few milliseconds after the answer so a
// click that starts a navigation cannot swallow the response.

(() => {
  if (globalThis.__sircodeContentLoaded) return
  globalThis.__sircodeContentLoaded = true

  const INTERACTIVE =
    'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="radio"],[role="menuitem"],[role="option"],[contenteditable="true"],[tabindex]:not([tabindex="-1"])'

  // Longer than any secret of the app's: it hides them first and shortens after that.
  const ROOM = 33_000
  const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, ROOM)

  function visible(el) {
    if (!(el instanceof Element)) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 1 && rect.height > 1 && rect.bottom >= -20 && rect.right >= -20
  }

  function nameOf(el) {
    const tag = el.tagName.toLowerCase()
    const type = (el.getAttribute('type') || '').toLowerCase()
    const label = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder')
    const text = tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : clean(el.innerText)
    let value = ''
    if (tag === 'input' || tag === 'textarea' || tag === 'select') {
      if (type !== 'password') value = clean(el.value)
    }
    return label || text || value || el.getAttribute('name') || ''
  }

  function roleOf(el) {
    const role = el.getAttribute('role')
    if (role) return role
    const tag = el.tagName.toLowerCase()
    if (tag === 'a') return 'link'
    if (tag === 'button') return 'button'
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase()
      if (type === 'checkbox') return 'checkbox'
      if (type === 'radio') return 'radio'
      if (type === 'submit' || type === 'button') return 'button'
      return 'input'
    }
    if (tag === 'textarea') return 'textarea'
    if (tag === 'select') return 'select'
    if (tag === 'summary') return 'button'
    return tag
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase()
    const role = roleOf(el)
    const name = nameOf(el)
    return `${role}${name ? ` "${name}"` : ''}${tag !== role ? ` <${tag}>` : ''}`
  }

  function find(target = {}) {
    if (Number.isFinite(target.x) && Number.isFinite(target.y)) {
      const el = document.elementFromPoint(target.x, target.y)
      return { el: el || document.body, point: { x: target.x, y: target.y }, label: `point ${target.x},${target.y}` }
    }
    if (target.ref) {
      const ref = String(target.ref).replace(/^@/, '')
      const el = document.querySelector(`[data-sircode-ref="${CSS.escape(ref)}"]`)
      if (!el) throw new Error(`Ref ${target.ref} is stale. Run browser_snapshot again and use the new ref.`)
      return { el, label: describe(el) }
    }
    if (target.selector) {
      let el
      try {
        el = document.querySelector(String(target.selector))
      } catch {
        throw new Error(`"${target.selector}" is not a valid CSS selector.`)
      }
      if (!el) throw new Error(`Nothing matches the selector "${target.selector}".`)
      return { el, label: describe(el) }
    }
    if (target.text) {
      const wanted = String(target.text).trim().toLowerCase()
      const candidates = [...document.querySelectorAll(INTERACTIVE)].filter(visible)
      const exact = candidates.find((el) => nameOf(el).toLowerCase() === wanted)
      const partial = candidates.find((el) => nameOf(el).toLowerCase().includes(wanted))
      const el = exact || partial
      if (!el) throw new Error(`No visible link, button or field says "${target.text}".`)
      return { el, label: describe(el) }
    }
    throw new Error('Give a ref from browser_snapshot, a CSS selector, visible text, or x and y.')
  }

  function rectOf(el) {
    const rect = el.getBoundingClientRect()
    return {
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    }
  }

  function mouse(el, type, point) {
    const rect = el?.getBoundingClientRect?.() ?? { left: 0, top: 0, width: 0, height: 0 }
    const x = point?.x ?? rect.left + rect.width / 2
    const y = point?.y ?? rect.top + rect.height / 2
    const options = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 }
    el?.dispatchEvent?.(new PointerEvent('pointerdown', { ...options, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    el?.dispatchEvent?.(new MouseEvent('mousedown', options))
    el?.dispatchEvent?.(new PointerEvent('pointerup', { ...options, pointerId: 1, pointerType: 'mouse', isPrimary: true }))
    el?.dispatchEvent?.(new MouseEvent('mouseup', options))
  }

  function scheduleClick(found, double) {
    const { el, point, label } = found
    el.scrollIntoView?.({ block: 'center', inline: 'center', behavior: 'instant' })
    const rect = rectOf(el)
    setTimeout(() => {
      mouse(el, 'click', point)
      el.click?.()
      if (double) setTimeout(() => { mouse(el, 'click', point); el.click?.() }, 80)
    }, 60)
    return { target: label, rect }
  }

  function setNativeValue(el, value) {
    if (el.isContentEditable) {
      el.focus()
      const selection = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      selection.removeAllRanges()
      selection.addRange(range)
      const inserted = document.execCommand('insertText', false, value)
      if (!inserted) el.textContent = value
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
      return
    }
    const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
    if (setter) setter.call(el, value)
    else el.value = value
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function typeInto(found, text, { submit = true, clear = true } = {}) {
    const { el, label } = found
    el.scrollIntoView?.({ block: 'center', behavior: 'instant' })
    el.focus?.()
    const next = clear ? String(text ?? '') : `${el.value ?? el.textContent ?? ''}${text ?? ''}`
    setNativeValue(el, next)
    const form = el.form || el.closest?.('form')
    if (submit) {
      setTimeout(() => {
        if (form?.requestSubmit) form.requestSubmit()
        else {
          const options = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }
          el.dispatchEvent(new KeyboardEvent('keydown', options))
          el.dispatchEvent(new KeyboardEvent('keyup', options))
        }
      }, 60)
    }
    return { target: label, valueLength: next.length }
  }

  function pressKey(found, key, modifiers = []) {
    const el = found?.el || document.activeElement || document.body
    el.focus?.()
    const mods = new Set((modifiers || []).map((value) => String(value).toLowerCase()))
    const options = {
      key,
      code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
      bubbles: true,
      cancelable: true,
      ctrlKey: mods.has('control') || mods.has('ctrl'),
      shiftKey: mods.has('shift'),
      altKey: mods.has('alt'),
      metaKey: mods.has('meta'),
    }
    setTimeout(() => {
      el.dispatchEvent(new KeyboardEvent('keydown', options))
      el.dispatchEvent(new KeyboardEvent('keyup', options))
      if (key === 'Enter') {
        const form = el.form || el.closest?.('form')
        if (form?.requestSubmit) form.requestSubmit()
      }
    }, 40)
    return { target: describe(el), key }
  }

  function snapshot(maxElements) {
    for (const el of document.querySelectorAll('[data-sircode-ref]')) el.removeAttribute('data-sircode-ref')
    let counter = 0
    const elements = []
    for (const el of document.querySelectorAll(INTERACTIVE)) {
      if (elements.length >= maxElements) break
      if (!visible(el)) continue
      const ref = `@q${++counter}`
      el.setAttribute('data-sircode-ref', ref.slice(1))
      const tag = el.tagName.toLowerCase()
      const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : undefined
      elements.push({
        ref,
        tag,
        role: roleOf(el),
        name: nameOf(el),
        type,
        value: type !== 'password' && (tag === 'input' || tag === 'textarea' || tag === 'select') ? clean(el.value) : '',
        checked: !!(el.checked || el.getAttribute('aria-checked') === 'true'),
        disabled: !!(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        href: tag === 'a' ? el.href : undefined,
        rect: rectOf(el),
      })
    }
    const headings = [...document.querySelectorAll('h1,h2,h3')]
      .filter(visible)
      .slice(0, 40)
      .map((el) => `${el.tagName.toLowerCase()}: ${clean(el.innerText)}`)
    return {
      title: document.title,
      url: location.href,
      viewport: { width: innerWidth, height: innerHeight },
      scrollY: Math.round(scrollY),
      headings,
      elements,
      text: String(document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 30_000 + ROOM),
    }
  }

  function textOf(selector, maxChars) {
    let el = document.body
    if (selector) {
      try {
        el = document.querySelector(selector)
      } catch {
        throw new Error(`"${selector}" is not a valid CSS selector.`)
      }
      if (!el) return { found: false, error: `Nothing matches "${selector}".` }
    }
    const text = (el.innerText || el.textContent || '').replace(/\n{3,}/g, '\n\n').trim()
    return { found: true, text: text.slice(0, maxChars + ROOM) }
  }

  function handle(command, params) {
    switch (command) {
      case 'snapshot':
        return snapshot(Math.max(10, Math.min(300, Number(params.maxElements) || 120)))
      case 'text':
        return textOf(params.selector ? String(params.selector) : '', Math.max(200, Math.min(60_000, Number(params.maxChars) || 20_000)))
      case 'click':
        return scheduleClick(find(params.target || {}), params.double === true)
      case 'type':
        return typeInto(find(params.target || {}), params.text ?? '', { submit: params.submit !== false, clear: params.clear !== false })
      case 'press': {
        let found = null
        if (params.target && (params.target.ref || params.target.selector || params.target.text)) found = find(params.target)
        return pressKey(found, String(params.key || 'Enter'), params.modifiers)
      }
      case 'scroll': {
        let target = null
        if (params.target && (params.target.ref || params.target.selector || params.target.text)) target = find(params.target)
        if (target) {
          target.el.scrollIntoView({ block: 'center', behavior: 'smooth' })
        } else {
          const direction = String(params.direction || 'down').toLowerCase()
          const amount = Number(params.amount) || Math.round(innerHeight * 0.8)
          if (direction === 'top') scrollTo({ top: 0, behavior: 'smooth' })
          else if (direction === 'bottom') scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' })
          else if (direction === 'up') scrollBy({ top: -amount, behavior: 'smooth' })
          else if (direction === 'left') scrollBy({ left: -amount, behavior: 'smooth' })
          else if (direction === 'right') scrollBy({ left: amount, behavior: 'smooth' })
          else scrollBy({ top: amount, behavior: 'smooth' })
        }
        return { direction: params.direction || (target ? 'element' : 'down'), scrollY: Math.round(scrollY) }
      }
      case 'probe':
        return {
          selector: params.selector ? !!document.querySelector(params.selector) : false,
          text: params.text ? (document.body?.innerText || '').toLowerCase().includes(String(params.text).toLowerCase()) : false,
          url: location.href,
          title: document.title,
        }
      default:
        throw new Error(`Unknown page command "${command}".`)
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'sircode-command') return false
    try {
      sendResponse(handle(message.command, message.params || {}))
    } catch (error) {
      sendResponse({ __error: error?.message || String(error) })
    }
    return false
  })
})()
