import type { ToolDef } from './tools'

const tabId = { type: 'integer', description: 'Tab id from browser_tabs. Omit for the tab this chat opened or used last, or the active tab if it never had one.' }
const refProp = { type: 'string', description: 'Element ref from browser_snapshot, e.g. "@q12".' }
const selectorProp = { type: 'string', description: 'CSS selector for the element.' }
const textTargetProp = { type: 'string', description: 'Visible text of the link, button or field.' }

export const BROWSER_TOOLS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'browser_status',
      description:
        'Checks the Sir Code browser extension: whether Chrome, Edge, Brave or another Chromium browser is connected, which browser it is, and where the extension folder lives. Use it first when a browser_* call says the extension is not connected.',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_tabs',
      description:
        "Lists and manages the person's real browser tabs through the Sir Code extension. list shows every open tab; open opens a URL in a new tab; activate focuses a tab; close closes one; reload, back and forward move through the page. Use list to see what is open before choosing tab_id.",
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'open', 'activate', 'close', 'reload', 'back', 'forward'],
            description: 'What to do. Default list.',
          },
          tab_id: tabId,
          url: { type: 'string', description: 'For open: the page to open, e.g. "google.com" or a full URL.' },
          active: { type: 'boolean', description: 'For open: switch to the new tab (default true).' },
          query: { type: 'string', description: 'For list: only tabs whose title or URL contains this.' },
          limit: { type: 'integer', description: 'For list: maximum tabs, 1-200. Default 80.' },
        },
        required: ['action'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_navigate',
      description:
        "Opens a URL in the person's real browser through the Sir Code extension, in the tab this chat used last, the active tab or a chosen one, and waits for it to load. Accepts a full URL or an address such as google.com. Use browser_search-style Google URLs (https://www.google.com/search?q=...) when a web search in their browser is what they asked for.",
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The page to open, e.g. "https://example.com" or "google.com".' },
          tab_id: tabId,
          new_tab: { type: 'boolean', description: 'Open in a new tab instead of the active one. Default false.' },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_snapshot',
      description:
        "Reads the page in the person's browser: title, URL, headings, visible text and every visible link, button and form field with a stable ref like @q12. Start here, then pass those refs to browser_click, browser_type, browser_press and browser_scroll. Refs expire after the page changes; take a new snapshot instead of guessing.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          max_elements: { type: 'integer', description: 'Maximum interactive elements, 10-300. Default 120.' },
          include_text: { type: 'boolean', description: 'Include the visible page text (default true). Set false for a compact structure-only read.' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_text',
      description:
        "Returns the visible text of the whole page in the person's browser, or of one element when selector is given. Use it to read an article, search results or a form message without the interactive element list.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          selector: selectorProp,
          max_chars: { type: 'integer', description: 'Maximum characters, 200-60000. Default 20000.' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_click',
      description:
        "Clicks a link, button or control in the person's real browser. Address it with a ref from browser_snapshot (best), a CSS selector, visible text, or x/y viewport coordinates. The tab is brought into view by the browser as needed; the click is a normal page event, not the user's physical mouse. After a click that navigates, the tool waits for the new page.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          ref: refProp,
          selector: selectorProp,
          text: textTargetProp,
          x: { type: 'number', description: 'Viewport x coordinate when there is no element.' },
          y: { type: 'number', description: 'Viewport y coordinate when there is no element.' },
          double: { type: 'boolean', description: 'Double-click. Default false.' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_type',
      description:
        "Types into an input, textarea, select or contenteditable field in the person's real browser, replacing what was there by default, and submits with Enter unless submit is false. Uses the native value setter and input/change events, so React and Google-style search boxes see the text.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          ref: refProp,
          selector: selectorProp,
          text: { type: 'string', description: 'The text to type.' },
          submit: { type: 'boolean', description: 'Submit the field with Enter or its form afterwards. Default true.' },
          clear: { type: 'boolean', description: 'Replace the existing value (default true); false appends.' },
        },
        required: ['text'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_press',
      description:
        "Presses a key or shortcut in the person's browser (Enter, Tab, Escape, ArrowDown, Space, a letter, or Control/Shift/Alt/Meta combinations). Optionally focus a field first with a ref or selector. Enter submits the field's form when it has one.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          key: { type: 'string', description: 'The key: Enter, Tab, Escape, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, Space, or one character.' },
          modifiers: {
            type: 'array',
            items: { type: 'string', enum: ['control', 'shift', 'alt', 'meta'] },
            description: 'Held keys, e.g. ["control"] for Control+C.',
          },
          ref: refProp,
          selector: selectorProp,
          text: textTargetProp,
        },
        required: ['key'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_scroll',
      description:
        "Scrolls the page in the person's browser up, down, left, right, to the top or bottom, or brings an element into view. Returns the new scroll position so you can tell whether the page moved.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          direction: { type: 'string', enum: ['down', 'up', 'top', 'bottom', 'left', 'right'], description: 'Where to scroll. Default down.' },
          amount: { type: 'integer', description: 'Pixels to scroll; defaults to about one viewport.' },
          ref: refProp,
          selector: selectorProp,
          text: textTargetProp,
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_wait',
      description:
        "Waits until a selector exists, some text appears or the address contains a value, then reports how long it took. Set gone true to wait for something to disappear. Use it after navigating, clicking or submitting instead of guessing the page is ready.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          selector: selectorProp,
          text: { type: 'string', description: 'Wait for the page text to contain this, ignoring case.' },
          url_includes: { type: 'string', description: 'Wait for the address to contain this, ignoring case.' },
          timeout_ms: { type: 'integer', description: 'Deadline in milliseconds, 300-30000. Default 5000.' },
          gone: { type: 'boolean', description: 'Wait for the condition to be false instead of true.' },
        },
        required: [],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_eval',
      description:
        "Runs JavaScript in the page in the person's browser and returns its value. It runs in the page's own context, so it can read app state the other tools cannot see. Use it for checks, not for actions the dedicated tools already cover; it can change the page and its data.",
      parameters: {
        type: 'object',
        properties: {
          tab_id: tabId,
          code: { type: 'string', description: 'JavaScript statements; use return, e.g. "return document.title". Async is allowed.' },
        },
        required: ['code'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'browser_screenshot',
      description:
        "Captures the visible viewport of a tab in the person's real browser as a PNG the model can look at. The tab is brought to the front first, so it may switch what the person is looking at. Use it when the look of the page matters; prefer browser_snapshot or browser_text for reading.",
      parameters: {
        type: 'object',
        properties: { tab_id: tabId },
        required: [],
        additionalProperties: false,
      },
    },
  },
]
