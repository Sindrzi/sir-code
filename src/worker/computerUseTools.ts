// Generated from electron/computer-use/tools.ts. Rebuild with: bun build electron/computer-use/tools.ts --target=node --format=esm --outfile=electron/computer-use/plugin.mjs
import type { ToolDef } from './tools'

export const COMPUTER_USE_TOOLS: ToolDef[] = [
  {
    "type": "function",
    "function": {
      "name": "computer_use_windows",
      "description": "Windows desktop: list open windows or installed apps (action='apps'), launch an app (action='launch', app=AppID or a full .exe path), and control a single window (focus, minimize, maximize, restore, move, resize, set_bounds, topmost, bring/send to back/front, move_to_monitor) or arrange several (swap, tile, cascade, stack). Address a window by numeric id or by a title/process substring.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "list",
              "focus",
              "minimize",
              "maximize",
              "restore",
              "move",
              "resize",
              "set_bounds",
              "topmost_on",
              "topmost_off",
              "bring_to_front",
              "send_to_back",
              "move_to_monitor",
              "close",
              "swap",
              "tile",
              "cascade",
              "stack",
              "apps",
              "launch"
            ],
            "description": "list = enumerate windows; other actions operate on windows."
          },
          "app": {
            "type": "string",
            "description": "For action=launch: an AppID from action=apps (e.g. Microsoft.WindowsNotepad_8wekyb3d8bbwe!App) or a full path to an .exe."
          },
          "window": {
            "type": "string",
            "description": "Window id (HWND) or a title/process substring."
          },
          "other": {
            "type": "string",
            "description": "Second window, for swap."
          },
          "windows": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "For tile/cascade/stack: list of windows; omit to use all non-minimized (optionally filtered by query)."
          },
          "x": {
            "type": "integer"
          },
          "y": {
            "type": "integer"
          },
          "w": {
            "type": "integer"
          },
          "h": {
            "type": "integer"
          },
          "monitor": {
            "type": "integer",
            "description": "Monitor index (0-based) for move_to_monitor and tile/cascade/stack."
          },
          "grid": {
            "type": "string",
            "description": "For tile, e.g. \"2x1\", \"2x2\", \"3x2\". Auto when omitted."
          },
          "confirm": {
            "type": "boolean",
            "description": "Required true for close."
          },
          "query": {
            "type": "string",
            "description": "For list: filter by title/process. For tile/cascade/stack: filter the fallback window pool."
          },
          "limit": {
            "type": "integer",
            "description": "For list (default 100)."
          }
        },
        "required": [
          "action"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_screenshot",
      "description": "Capture the screen as an image attachment. GUIDANCE (not a hard rule): do NOT use screenshots for everything — prefer computer_use_ocr (text + positions), computer_use_ui (element tree), computer_use_verify (did it change / is the text there / pixel colour) and saved macros; take a screenshot only when you really must SEE something and no OCR/tree/CLI check can answer it. Images are downscaled by default (scale 0.5) to save tokens/cost — pass scale:1 only for the most important decisions.",
      "parameters": {
        "type": "object",
        "properties": {
          "target": {
            "type": "string",
            "enum": [
              "screen",
              "monitor",
              "window"
            ],
            "description": "Default: screen (all monitors)."
          },
          "monitor": {
            "type": "integer",
            "description": "Monitor index (0-based) for target=monitor."
          },
          "window": {
            "type": "string",
            "description": "Window id or title/process substring for target=window."
          },
          "cursor": {
            "type": "boolean",
            "description": "Draw the mouse cursor into the image."
          },
          "scale": {
            "type": "number",
            "description": "Downscale factor (default 0.5 = half size, cheaper; 1 = full resolution for important checks; 0.25 = cheap overview)."
          }
        },
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_ocr",
      "description": "Read text from the screen LOCALLY (RapidOCR PP-OCRv6 ONNX, CPU) and return it as text/markdown with positions — WITHOUT sending an image to the model (big token savings). Use it instead of screenshot when you only need the words: dialog texts, menus, chat, forms, tables (markdown), error messages. format=ui returns short items (buttons/labels) with clickable screen coordinates — the 'button tree' for apps that expose no UI Automation (games, canvases, remote desktops). Supports Polish and other languages (auto-detected); headings/lists/tables are reconstructed; bold/italic are rough estimates. Optionally 'click' a matching text right away (real input, since modern apps ignore posted clicks). For speed, pass 'region' (or target=window) so only that part is OCR'd.",
      "parameters": {
        "type": "object",
        "properties": {
          "target": {
            "type": "string",
            "enum": [
              "screen",
              "monitor",
              "window"
            ],
            "description": "What to read (default screen). window needs id/title."
          },
          "monitor": {
            "type": "integer",
            "description": "Monitor index (0-based) for target=monitor."
          },
          "window": {
            "type": "string",
            "description": "Window id or title/process substring for target=window."
          },
          "region": {
            "type": "string",
            "description": "Optional crop BEFORE OCR, in screen coordinates: \"x,y,w,h\". Much faster for a dialog/panel."
          },
          "format": {
            "type": "string",
            "enum": [
              "markdown",
              "text",
              "ui",
              "json"
            ],
            "description": "markdown (default: structure+positions), text (plain lines), ui (clickable items with coords), json (all items: text, box, screen_rect, conf, lang, style)."
          },
          "fast": {
            "type": "boolean",
            "description": "Use the tiny models (much faster, a bit less accurate)."
          },
          "min_conf": {
            "type": "number",
            "description": "Drop items below this confidence (default 0.45)."
          },
          "text_score": {
            "type": "number",
            "description": "Detection score floor (default 0.35; lower = catches faint UI text like 'Options...' but more noise)."
          },
          "box_thresh": {
            "type": "number",
            "description": "Box threshold (default 0.4; lower = more boxes)."
          },
          "max_items": {
            "type": "integer",
            "description": "Cap the number of items (default 600)."
          },
          "click": {
            "type": "string",
            "description": "After OCR, click the item whose text best matches this string (exact/prefix/substring/letter-overlap) using real input."
          }
        },
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_keyboard",
      "description": "Send keyboard input to Windows. Delivery: with a window given (and no focus:true) the keys are posted as Windows messages DIRECTLY to that window — it does NOT need focus and the user is not disturbed. Set focus:true (or mode:'focus') only when an app ignores posted input; that brings the window to the front. action=type writes text (uppercase/special/Polish chars, \\n → Enter, \\t → Tab); action=keys presses keys/hotkeys (\"enter\", \"ctrl+c\", \"alt+f4\"). dry_run:true validates without sending.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "type",
              "keys"
            ],
            "description": "type = write text; keys = press keys/hotkeys."
          },
          "text": {
            "type": "string",
            "description": "For action=type: the text to write (\\n = Enter, \\t = Tab)."
          },
          "key": {
            "type": "string",
            "description": "For action=keys: a single key or combo, e.g. \"enter\" or \"ctrl+c\"."
          },
          "keys": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "For action=keys: a sequence of keys/combos pressed in order."
          },
          "window": {
            "type": "string",
            "description": "Target window (id or title/process substring). Without focus:true the input is posted straight to it (no focus needed)."
          },
          "focus": {
            "type": "boolean",
            "description": "Bring the window to the front first (may disturb the user). Only when the app ignores posted input."
          },
          "mode": {
            "type": "string",
            "enum": [
              "auto",
              "targeted",
              "focus"
            ],
            "description": "auto (default): targeted when a window is given, otherwise real input to the focused window. targeted: post messages, never focus. focus: raise the window and use real input."
          },
          "delay": {
            "type": "integer",
            "description": "Delay per typed char in ms (default 25)."
          },
          "press_delay": {
            "type": "integer",
            "description": "Delay after each key/combo in ms (default 60)."
          },
          "repeat": {
            "type": "integer",
            "description": "For action=keys: repeat the whole sequence N times (default 1)."
          },
          "submit": {
            "type": "boolean",
            "description": "For action=type: press Enter after writing (e.g. to submit a chat message)."
          },
          "dry_run": {
            "type": "boolean",
            "description": "Validate/echo the input without sending any keystrokes."
          }
        },
        "required": [
          "action"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_mouse",
      "description": "Move a SEPARATE on-screen agent cursor (visible overlay; the user's real mouse is untouched) and act with it. The cursor glides to the target, then acts. Delivery: clicks are posted as Windows messages straight to the window under the point (or to the explicit 'window') — no focus needed, the user is not disturbed. If a target is occluded, pass 'window' to address it directly. focus:true only when an app ignores posted input (raises the window; may disturb the user). mode:'real' uses SendInput instead. NOTE: drag and draw use real SendInput by default — modern apps (WinUI/UWP/Chromium) ignore posted mouse input entirely, so posted drags silently do nothing; the user's cursor is restored afterwards unless restore:false. Pass mode:'messages' for the no-disturb path on classic Win32 apps. Actions: move/goto, click/double_click/right_click/middle_click (+button x1/x2), down/up, drag, draw, scroll, position, show/hide.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "move",
              "goto",
              "click",
              "double_click",
              "right_click",
              "middle_click",
              "down",
              "up",
              "drag",
              "draw",
              "scroll",
              "position",
              "show",
              "hide"
            ]
          },
          "x": {
            "type": "integer",
            "description": "Target X (move/goto/click, or drag start)."
          },
          "y": {
            "type": "integer",
            "description": "Target Y."
          },
          "to_x": {
            "type": "integer",
            "description": "Drag end X."
          },
          "to_y": {
            "type": "integer",
            "description": "Drag end Y."
          },
          "points": {
            "type": "array",
            "items": {
              "type": "array",
              "items": {
                "type": "integer"
              }
            },
            "description": "For draw: [[x,y],[x,y],…] path."
          },
          "button": {
            "type": "string",
            "enum": [
              "left",
              "right",
              "middle",
              "x1",
              "x2"
            ],
            "description": "Mouse button (default left)."
          },
          "amount": {
            "type": "integer",
            "description": "Scroll wheel notches (positive = up)."
          },
          "duration": {
            "type": "integer",
            "description": "Glide time in ms (0 = automatic, based on distance)."
          },
          "window": {
            "type": "string",
            "description": "Address this window (id or title substring) directly — works even when occluded; the click goes to it, not to whatever is on top."
          },
          "focus": {
            "type": "boolean",
            "description": "Raise/focus the target window first (only when needed; may disturb the user)."
          },
          "mode": {
            "type": "string",
            "enum": [
              "messages",
              "real"
            ],
            "description": "Delivery: messages (never touches the real cursor; ignored by modern WinUI/UWP/Chromium apps) or real (SendInput). Clicks default to messages; drag/draw default to real (posted drags are unreliable), down/up default to messages."
          },
          "restore": {
            "type": "boolean",
            "description": "In mode=real, restore the user's cursor position afterwards (default true)."
          }
        },
        "required": [
          "action"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_script",
      "description": "Run a WHOLE planned sequence of mouse+keyboard steps in ONE call — instead of click → check → type → check (many slow round trips). The daemon executes the steps back-to-back with tiny gaps (default 80 ms) while the agent cursor visibly glides/clicks on screen, so the user still sees everything. Perfect for dialogs and repetitive flows: focus the window, type into a field, press a shortcut, click a button — planned up front and done at once. Steps: move, click, dclick, drag, type (real typing), text (posted typing into the target window, no focus), keys (real hotkey e.g. ctrl+s), keyp (posted hotkey), wait, focus (raise a window), win (set default target window for posted actions), scroll, down/up, gap. Use click mode:'real' for modern apps (WinUI/Chromium).",
      "parameters": {
        "type": "object",
        "properties": {
          "steps": {
            "type": "array",
            "items": {
              "type": "object"
            },
            "description": "Ordered steps. Examples: {do:'focus', window:'Notatnik'} · {do:'click', x:100, y:200, mode:'real'} · {do:'type', text:'hello'} · {do:'keys', key:'ctrl+s'} · {do:'wait', ms:400} · {do:'text', text:'abc'} (posted to the target window) · {do:'drag', x,y,to_x,to_y} · {do:'scroll', amount:-3} · {do:'click_text', text:'Zapisz'} (OCR finds the text and clicks it — survives window moves) · {do:'ocr', window:'Notatnik'} (read the screen once; later click_text steps reuse it)."
          },
          "gap": {
            "type": "integer",
            "description": "Delay between steps in ms (default 80; smaller = faster, bigger = safer)."
          },
          "window": {
            "type": "string",
            "description": "Default target window (id or title/process substring) for posted actions and typing."
          },
          "run": {
            "type": "string",
            "description": "Replay a SAVED macro by name (no planning, no model)."
          },
          "save": {
            "type": "string",
            "description": "Save 'steps' (or the current recording) under this macro name. Save only the important, reusable flows — not every one-off."
          },
          "description": {
            "type": "string",
            "description": "For save: a short description of what the macro does."
          },
          "list": {
            "type": "boolean",
            "description": "List saved macros."
          },
          "delete": {
            "type": "string",
            "description": "Delete a saved macro by name."
          },
          "record": {
            "type": "string",
            "enum": [
              "start",
              "stop"
            ],
            "description": "start/stop recording the actions you perform (mouse/keyboard/script steps) — pair with save to store the recording."
          }
        },
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_explore",
      "description": "Map a menu/dialog as a BUTTON TREE before acting — one call returns the whole map, so you can then write ONE macro (script + click_text) without screenshotting every step. How: reads the current view (OCR), then clicks each button one by one to discover which submenu it opens (recording the labels+coordinates found), pressing the back key in between. SAFETY: never clicks labels matching the built-in deny list (quit/exit/delete/buy/shop/reset/...) or your extra deny; use 'match' to probe only chosen labels (recommended); 'max_items' bounds the number of probes. Chain calls to go deeper: explore({match:['Options']}) → explore({match:['Music and Sound']}).",
      "parameters": {
        "type": "object",
        "properties": {
          "window": {
            "type": "string",
            "description": "Window id or title/process substring (recommended: the game/app window)."
          },
          "target": {
            "type": "string",
            "enum": [
              "screen",
              "monitor"
            ],
            "description": "If no window: screen (default) or monitor."
          },
          "monitor": {
            "type": "integer",
            "description": "Monitor index for target=monitor."
          },
          "region": {
            "type": "string",
            "description": "Optional crop \"x,y,w,h\" (screen coords) to limit what is read."
          },
          "match": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Probe ONLY labels containing one of these strings (case-insensitive). Strongly recommended."
          },
          "depth": {
            "type": "integer",
            "description": "1 (default) = probe the current level only. 2 = also probe one level inside each discovered submenu (slower, more clicks)."
          },
          "max_items": {
            "type": "integer",
            "description": "Max labels to probe per level (default 8)."
          },
          "deny": {
            "type": "array",
            "items": {
              "type": "string"
            },
            "description": "Extra labels never to click (substring match)."
          },
          "back_key": {
            "type": "string",
            "description": "Key that returns/goes back (default escape)."
          },
          "wait_ms": {
            "type": "integer",
            "description": "Wait after each click/back in ms (default 800)."
          }
        },
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_macros",
      "description": "Saved macros (level 3): record once, replay forever — even without the AI (run-macro.ps1). Actions: list (show saved macros), record:'start'/'stop' (capture the mouse/keyboard/script actions you perform), save (store the recording or given steps under a name), run (replay a saved macro — no planning), delete. Save only the IMPORTANT, reusable flows (not every one-off). Macros support every step the script tool supports (click, click_text, drag, draw, type, text, paste, keys, wait, focus, ocr, …).",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "list",
              "record_start",
              "record_stop",
              "save",
              "run",
              "delete"
            ],
            "description": "What to do."
          },
          "name": {
            "type": "string",
            "description": "Macro name (save/run/delete)."
          },
          "description": {
            "type": "string",
            "description": "For save: short description of what the macro does."
          },
          "steps": {
            "type": "array",
            "items": {
              "type": "object"
            },
            "description": "For save: explicit steps (omit to save the current recording)."
          }
        },
        "required": [
          "action"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_verify",
      "description": "Verify an action WITHOUT a screenshot (very few tokens, high certainty). check=changed: compares the current view with the last one (per region) and says HOW MUCH and WHERE it changed — call it once before the action (baseline) and once after. check=text: is a text visible (or absent) on a window/region. check=title: does the window exist / is it focused / its rect. check=pixel: colour at x,y (e.g. did the button turn green). Combine with the script tool's {do:'expect'} steps to check inside a macro (fail fast).",
      "parameters": {
        "type": "object",
        "properties": {
          "check": {
            "type": "string",
            "enum": [
              "changed",
              "text",
              "title",
              "pixel"
            ],
            "description": "What to verify."
          },
          "window": {
            "type": "string",
            "description": "Window id or title/process substring (for target=window and check=title)."
          },
          "target": {
            "type": "string",
            "enum": [
              "screen",
              "window",
              "monitor"
            ],
            "description": "What to look at (default: window when 'window' given, else screen)."
          },
          "monitor": {
            "type": "integer",
            "description": "Monitor index for target=monitor."
          },
          "region": {
            "type": "string",
            "description": "Limit to \"x,y,w,h\" (screen coords) — faster and more precise."
          },
          "text": {
            "type": "string",
            "description": "For check=text: the text to look for."
          },
          "absent": {
            "type": "boolean",
            "description": "For check=text: true = expect it to be GONE (e.g. dialog closed)."
          },
          "pixel": {
            "type": "string",
            "description": "For check=pixel: \"x,y\" in screen coords."
          },
          "key": {
            "type": "string",
            "description": "For check=changed: a name for this region's baseline (default derived from target/region)."
          }
        },
        "required": [
          "check"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_write",
      "description": "Write text into a CHOSEN window — you pick the window and it goes there. The tool does the boring parts: raises the window (and drops the topmost flag afterwards), types (posted messages first — no focus needed — with real input as fallback for WinUI/UWP), optionally presses Enter, and (by default) VERIFIES with OCR that the text really landed. Returns a short ✓/✗. Use it instead of keyboard when you know the target window; use computer_use_keyboard when you need fine control over keys/combos.",
      "parameters": {
        "type": "object",
        "properties": {
          "window": {
            "type": "string",
            "description": "Target window (id or title/process substring)."
          },
          "text": {
            "type": "string",
            "description": "Text to write (\\n = Enter, \\t = Tab)."
          },
          "submit": {
            "type": "boolean",
            "description": "Press Enter after writing (e.g. submit a chat message)."
          },
          "method": {
            "type": "string",
            "enum": [
              "auto",
              "posted",
              "real"
            ],
            "description": "auto (default): posted first, real fallback; posted: messages only; real: SendInput only."
          },
          "verify": {
            "type": "boolean",
            "description": "Read the window back with OCR to confirm the text landed (default true; disable to save a few seconds)."
          }
        },
        "required": [
          "window",
          "text"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_user_click",
      "description": "Click like a HUMAN — for apps that must treat it as a normal user click (Chromium/Electron windows like Avast's UI, games, launchers). The REAL cursor travels to the target in many small steps, settles with a micro-move, then presses and releases with a realistic duration (OS-level input, not posted messages). It also checks window permissions first: if the target runs ELEVATED (antivirus/security UIs usually do) and the agent does not, it reports that clearly instead of silently doing nothing (Windows UIPI blocks such input).",
      "parameters": {
        "type": "object",
        "properties": {
          "x": {
            "type": "integer",
            "description": "Target X (screen pixels)."
          },
          "y": {
            "type": "integer",
            "description": "Target Y."
          },
          "button": {
            "type": "string",
            "enum": [
              "left",
              "right",
              "middle"
            ],
            "description": "Mouse button (default left)."
          },
          "double": {
            "type": "boolean",
            "description": "Double click."
          },
          "restore": {
            "type": "boolean",
            "description": "Put the user's cursor back afterwards (default true)."
          },
          "window": {
            "type": "string",
            "description": "Optional target window (id or title/process substring): it gets raised first and its permissions are checked."
          }
        },
        "required": [
          "x",
          "y"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_ui",
      "description": "PRECISE, element-level control of native Windows apps via UI Automation — the desktop equivalent of the browser's refs: you name what you want, the system finds and clicks it; no pixel guessing. Workflow: action='tree' (or 'find') returns elements with refs like @u12; then action='act' with that ref (prefers semantic patterns: invoke/toggle/select/expand/value/range; falls back to a click at the element's center through the agent mouse). refs expire after a new tree/find. Also: hover (glide the agent cursor onto an element), drag (ref to ref), read state, scroll_into_view.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "tree",
              "find",
              "act",
              "hover",
              "drag"
            ],
            "description": "tree/find = inspect elements (returns refs); act/hover/drag = use a ref."
          },
          "window": {
            "type": "string",
            "description": "For tree/find: window (id or title substring). Omit for the whole desktop (shallow depth recommended)."
          },
          "depth": {
            "type": "integer",
            "description": "For tree: max depth (default 3)."
          },
          "max": {
            "type": "integer",
            "description": "For tree/find: max elements (default 120 / 50)."
          },
          "name": {
            "type": "string",
            "description": "For find: case-insensitive substring of the element name."
          },
          "type": {
            "type": "string",
            "description": "For find: control type substring, e.g. Button, Edit, CheckBox, ComboBox, ListItem, MenuItem, TabItem."
          },
          "ref": {
            "type": "string",
            "description": "For act/hover: element ref from the latest tree/find, e.g. @u12."
          },
          "act": {
            "type": "string",
            "enum": [
              "click",
              "invoke",
              "focus",
              "set_value",
              "get_value",
              "text",
              "read",
              "toggle",
              "select",
              "expand",
              "collapse",
              "scroll_into_view",
              "set_range"
            ],
            "description": "For act: what to do with the element (default: read). 'text' reads the element's text content."
          },
          "value": {
            "type": "string",
            "description": "For set_value / set_range."
          },
          "from": {
            "type": "string",
            "description": "For drag: source element ref."
          },
          "to": {
            "type": "string",
            "description": "For drag: target element ref."
          }
        },
        "required": [
          "action"
        ],
        "additionalProperties": false
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "computer_use_mode",
      "description": "Computer-use mode gate. 'normal' (default): the agent may take screenshots and manage windows, but the mouse and keyboard are BLOCKED. 'on': enables all input tools (mouse, keyboard, UI Automation actions) AND shows a permanent on-screen notice (\"Komputerem steruje Sir Code\") that stays visible until the mode is turned off. Use action='status' to check.",
      "parameters": {
        "type": "object",
        "properties": {
          "action": {
            "type": "string",
            "enum": [
              "status",
              "on",
              "off"
            ],
            "description": "status (default) | on | off."
          }
        },
        "additionalProperties": false
      }
    }
  }
]

