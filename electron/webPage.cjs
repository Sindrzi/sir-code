// Stands in every page of the sidebar browser before its first script: the
// preload script of the page, and through the debugger in the frames of one an
// agent works in. When the focus that an agent's page only believed in ends, no
// script hears of it, so its menus stay open. The guard says when that is.
;(() => {
  let ending = false
  const stop = (event) => ending && event.stopImmediatePropagation()
  for (const type of ['blur', 'focusout']) window.addEventListener(type, stop, true)
  window.addEventListener('sircode-focus-ends', () => (ending = true))
  window.addEventListener('sircode-focus-ended', () => (ending = false))
})()
