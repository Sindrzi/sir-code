// Every connector and skill the Plugins page lists, also searched by the
// search palette.
import { Box, Gamepad2, Wand2, type LucideIcon } from 'lucide-react'

import type { QUICK_MCP } from './quickMcp'

export type Kind = 'connector' | 'skill'
export type Bundle = {
  skills: { name: string; description: string }[]
  code: string[]
}
export type ToolEntry = { name: string; description: string; source: string }
export type Plugin = {
  id: string
  name: string
  description: string
  provider: string
  kind: Kind
  color: string
  Icon?: LucideIcon
  /** A real brand logo in public/plugins, instead of a generic icon. */
  iconUrl?: string
  /** Round the logo, for avatars and other non-square marks. */
  round?: boolean
  source?: string
  bundle?: Bundle
  /** A connector that is already available, rather than waiting for a key. */
  builtIn?: boolean
  /** Connected from its dialog, as this MCP server. */
  mcp?: keyof typeof QUICK_MCP
  /** Extra setup shown in the connector's dialog. */
  note?: string
  /** The tools a connector gives the agent. */
  tools?: ToolEntry[]
}

export const CONNECTORS: Plugin[] = [
  { id: 'roblox-studio', name: 'Roblox Studio', description: 'Build and test your game: scripts, parts, models and play mode in the open place.', provider: 'Roblox · built into Studio', kind: 'connector', color: '#00a2ff', Icon: Gamepad2, mcp: 'roblox-studio' },
  { id: 'blender', name: 'Blender', description: 'Model, light and render in the open Blender scene.', provider: 'Community · mcp-for-blender', kind: 'connector', color: '#ea7600', Icon: Box, mcp: 'blender' },
  { id: 'perchance', name: 'Perchance', description: 'Images, text and the agent of your perchance.org/api-gen page.', provider: 'Unofficial · public channel', kind: 'connector', color: '#8b5cf6', Icon: Wand2, mcp: 'perchance' },
  { id: 'gmail', name: 'Gmail', description: 'Read, search and draft email in your inbox.', provider: 'Google', kind: 'connector', color: '#ea4335', iconUrl: '/plugins/gmail.svg' },
  { id: 'drive', name: 'Google Drive', description: 'Find, read and organise files and folders.', provider: 'Google', kind: 'connector', color: '#1a73e8', iconUrl: '/plugins/drive.svg' },
  { id: 'calendar', name: 'Google Calendar', description: 'Check availability and plan events.', provider: 'Google', kind: 'connector', color: '#4285f4', iconUrl: '/plugins/calendar.svg' },
  { id: 'slack', name: 'Slack', description: 'Search channels and send messages.', provider: 'Salesforce', kind: 'connector', color: '#4a154b', iconUrl: '/plugins/slack.svg' },
  { id: 'notion', name: 'Notion', description: 'Read pages and create notes and databases.', provider: 'Notion', kind: 'connector', color: '#111111', iconUrl: '/plugins/notion.svg' },
  { id: 'github', name: 'GitHub', description: 'Browse repositories, issues and pull requests.', provider: 'GitHub', kind: 'connector', color: '#24292f', iconUrl: '/plugins/github.svg' },
  { id: 'figma', name: 'Figma', description: 'Inspect designs, components and comments.', provider: 'Figma', kind: 'connector', color: '#f24e1e', iconUrl: '/plugins/figma.svg' },
  { id: 'linear', name: 'Linear', description: 'Read and update issues and projects.', provider: 'Linear', kind: 'connector', color: '#5e6ad2', iconUrl: '/plugins/linear.svg' },
  { id: 'outlook', name: 'Outlook', description: 'Search mail and manage your calendar.', provider: 'Microsoft', kind: 'connector', color: '#0078d4', iconUrl: '/plugins/outlook.svg' },
  { id: 'jira', name: 'Jira', description: 'Track tickets, sprints and project status.', provider: 'Atlassian', kind: 'connector', color: '#0052cc', iconUrl: '/plugins/jira.svg' },
  { id: 'dropbox', name: 'Dropbox', description: 'Find and share files from your account.', provider: 'Dropbox', kind: 'connector', color: '#0061ff', iconUrl: '/plugins/dropbox.svg' },
  { id: 'stripe', name: 'Stripe', description: 'Look up customers, payments and invoices.', provider: 'Stripe', kind: 'connector', color: '#635bff', iconUrl: '/plugins/stripe.svg' },
  { id: 'hubspot', name: 'HubSpot', description: 'Work with contacts, deals and tickets.', provider: 'HubSpot', kind: 'connector', color: '#ff7a59', iconUrl: '/plugins/hubspot.svg' },
  { id: 'discord', name: 'Discord', description: 'Read channels and post updates.', provider: 'Discord', kind: 'connector', color: '#5865f2', iconUrl: '/plugins/discord.svg' },
  { id: 'teams', name: 'Microsoft Teams', description: 'Search chats, channels and meetings.', provider: 'Microsoft', kind: 'connector', color: '#6264a7', iconUrl: '/plugins/teams.svg' },
  { id: 'airtable', name: 'Airtable', description: 'Browse bases, tables and records.', provider: 'Airtable', kind: 'connector', color: '#18bfff', iconUrl: '/plugins/airtable.svg' },
  { id: 'webflow', name: 'Webflow', description: 'Read sites, pages and CMS content.', provider: 'Webflow', kind: 'connector', color: '#146ef5', iconUrl: '/plugins/webflow.svg' },
  {
    id: 'computer-use',
    name: 'Computer Use',
    description: 'See the screen and control Windows apps with the mouse, keyboard, OCR and UI Automation.',
    provider: 'Sir Code · local Windows bridge',
    kind: 'connector',
    color: '#0078d4',
    iconUrl: '/plugins/windows.svg',
    builtIn: true,
    tools: [
      { name: 'computer_use_windows', description: 'List windows and installed apps, launch an app, focus, move, resize, tile, cascade and close windows.', source: 'Codex + OpenCode' },
      { name: 'computer_use_screenshot', description: 'Capture the screen, one monitor or one window as a PNG the model can see.', source: 'Codex + Claude Code + OpenCode' },
      { name: 'computer_use_ocr', description: 'Read text from the screen locally, with positions, tables and clickable UI items.', source: 'OpenCode' },
      { name: 'computer_use_keyboard', description: 'Type text or press keys and shortcuts, targeted at a window or the focused one.', source: 'Codex + Claude Code + OpenCode' },
      { name: 'computer_use_mouse', description: 'Move an on-screen agent cursor, click, drag, draw and scroll without taking the real mouse.', source: 'Codex + Claude Code + OpenCode' },
      { name: 'computer_use_ui', description: 'Inspect the accessibility tree and click, focus, set values, toggle or expand elements by ref.', source: 'Codex + Claude Code + OpenCode' },
      { name: 'computer_use_write', description: 'Write into a chosen window, with a posted-input first attempt and a real-input fallback, then verify by OCR.', source: 'OpenCode' },
      { name: 'computer_use_user_click', description: 'Click like a person with smooth cursor movement, for Chromium, Electron, games and launchers.', source: 'OpenCode' },
      { name: 'computer_use_verify', description: 'Check that the screen changed, text appeared or disappeared, a window is focused, or a pixel has a colour.', source: 'OpenCode' },
      { name: 'computer_use_script', description: 'Run a whole sequence of clicks, typing, OCR and checks as one macro with fail-fast expectations.', source: 'OpenCode' },
      { name: 'computer_use_explore', description: 'Map menus and buttons by opening them one by one and recording what each reveals.', source: 'OpenCode' },
      { name: 'computer_use_macros', description: 'Record, save, replay and delete reusable desktop macros, including replay without the model.', source: 'OpenCode' },
      { name: 'computer_use_mode', description: 'The permission gate: status, on or off, with a visible on-screen notice while input is enabled.', source: 'OpenCode' },
    ],
  },
  {
    id: 'browser-control',
    name: 'Browser Control',
    description: 'Chat with Sir Code in the browser side panel and drive Chrome, Edge, Brave or another Chromium browser through a small Sir Code extension: tabs, pages, clicks, typing, scrolling and screenshots.',
    provider: 'Sir Code · browser extension',
    kind: 'connector',
    color: '#4285f4',
    iconUrl: '/plugins/chrome.svg',
    builtIn: true,
    note: 'One-time setup: open chrome://extensions, turn on Developer mode, choose “Load unpacked” and select the browser-extension folder: resources\\app\\browser-extension where Sir Code is installed, or in its source folder. The toolbar button opens the chat in the browser’s side panel and puts the current tab in a “Sir Code” tab group. Keep Sir Code running and the browser open; the extension reconnects by itself. It only talks to 127.0.0.1 and sends nothing to the internet.',
    tools: [
      { name: 'browser_status', description: 'Check whether the extension is connected, which browser it is, and where its folder lives.', source: 'Sir Code extension' },
      { name: 'browser_tabs', description: 'List open tabs and open, focus, close, reload, or go back and forward in them.', source: 'Sir Code extension' },
      { name: 'browser_navigate', description: 'Open a URL or Google search in the active tab or a new tab, and wait for it to load.', source: 'Sir Code extension' },
      { name: 'browser_snapshot', description: 'Read the title, headings, text and every visible link, button and field with a stable ref.', source: 'Sir Code extension' },
      { name: 'browser_text', description: 'Read the visible text of the page or of one element, without the element list.', source: 'Sir Code extension' },
      { name: 'browser_click', description: 'Click a link, button or control by ref, CSS selector, visible text or coordinates.', source: 'Sir Code extension' },
      { name: 'browser_type', description: 'Type into a field with native input events and optionally submit its form.', source: 'Sir Code extension' },
      { name: 'browser_press', description: 'Press a key or shortcut such as Enter, Tab or Control+C, optionally in a chosen field.', source: 'Sir Code extension' },
      { name: 'browser_scroll', description: 'Scroll the page up, down, left, right, to the top or bottom, or to an element.', source: 'Sir Code extension' },
      { name: 'browser_wait', description: 'Wait for a selector, text or URL instead of guessing that the page is ready.', source: 'Sir Code extension' },
      { name: 'browser_eval', description: 'Run JavaScript in the page for checks the other tools cannot express.', source: 'Sir Code extension' },
      { name: 'browser_screenshot', description: 'Capture the visible viewport of the active tab as a PNG the model can look at.', source: 'Sir Code extension' },
    ],
  },
]

/**
 * anthropics/skills keeps every skill in its own folder with a SKILL.md, so
 * each one gets its own card here rather than being collapsed into a bundle.
 */
export const ANTHROPIC_SKILLS: { slug: string; description: string }[] = [
  { slug: 'academy-guide', description: 'Find matching Claude Academy courses and tutorials for how-to questions.' },
  { slug: 'algorithmic-art', description: 'Create original generative art with p5.js, seeded randomness and interactive parameters.' },
  { slug: 'brand-guidelines', description: "Apply Anthropic's official brand colors and typography to an artifact." },
  { slug: 'canvas-design', description: 'Create posters, art and print-ready PNG or PDF designs with a clear visual point of view.' },
  { slug: 'claude-api', description: 'Reference for Claude API model ids, pricing, parameters, streaming, tools, MCP and caching.' },
  { slug: 'discernment-nudge', description: 'Append 2-3 specific follow-up checks to substantive answers before finalizing them.' },
  { slug: 'doc-coauthoring', description: 'Co-author docs, proposals, specs and decision records in a structured workflow.' },
  { slug: 'docx', description: 'Create, read, edit and inspect Word .docx and .dotx documents, including tracked changes.' },
  { slug: 'frontend-design', description: 'Set a distinctive visual direction when building or reshaping a user interface.' },
  { slug: 'internal-comms', description: 'Write status reports, leadership updates, newsletters, FAQs and incident reports.' },
  { slug: 'mcp-builder', description: 'Build high-quality MCP servers in Python with FastMCP or TypeScript with the MCP SDK.' },
  { slug: 'pdf', description: 'Read, merge, split, fill, encrypt, OCR and create PDF files.' },
  { slug: 'pptx', description: 'Create, read and edit PowerPoint .pptx and .potx decks, layouts and speaker notes.' },
  { slug: 'skill-creator', description: 'Create new skills, improve existing ones and measure their performance.' },
  { slug: 'slack-gif-creator', description: 'Create animated GIFs optimized for Slack, with validation and animation ideas.' },
  { slug: 'theme-factory', description: 'Style slides, docs, reports and HTML pages with one of 10 preset themes.' },
  { slug: 'web-artifacts-builder', description: 'Build complex React, Tailwind and shadcn/ui HTML artifacts with state and routing.' },
  { slug: 'webapp-testing', description: 'Test local web apps with Playwright: functionality, UI behavior, screenshots and logs.' },
  { slug: 'xlsx', description: 'Create, read, edit, clean and chart Excel .xlsx, .xlsm, .csv and .tsv files.' },
]

export const ANTHROPIC: Plugin[] = ANTHROPIC_SKILLS.map((skill) => ({
  id: `anthropic-${skill.slug}`,
  name: skill.slug,
  description: skill.description,
  provider: 'Anthropic · anthropics/skills',
  kind: 'skill',
  color: '#d97757',
  iconUrl: '/plugins/anthropic.png',
  round: true,
  source: `https://github.com/anthropics/skills/tree/main/skills/${skill.slug}`,
}))

/** The Superpowers repository ships all its skills as one plugin, with hooks and scripts. */
export const SUPERPOWERS: Plugin = {
  id: 'superpowers',
  name: 'Superpowers',
  description: 'A complete software-development methodology: 15 skills that work together, from the first idea to a finished branch.',
  provider: 'obra · github.com/obra/superpowers',
  kind: 'skill',
  color: '#6b4ee6',
  iconUrl: '/plugins/superpowers.jpg',
  round: true,
  source: 'https://github.com/obra/superpowers',
  bundle: {
    skills: [
      { name: 'using-superpowers', description: 'Establishes how an agent finds and invokes skills at the start of a conversation.' },
      { name: 'brainstorming', description: 'Turns a rough request into a design through questions, options and trade-offs.' },
      { name: 'writing-plans', description: 'Breaks a spec into an implementation plan with small, verifiable tasks.' },
      { name: 'executing-plans', description: 'Works through a plan inline when subagents are unavailable or inline execution was chosen.' },
      { name: 'subagent-driven-development', description: 'Dispatches independent plan tasks to subagents and reviews their work.' },
      { name: 'dispatching-parallel-agents', description: 'Runs two or more independent tasks in parallel without shared state.' },
      { name: 'test-driven-development', description: 'Enforces red/green TDD before writing implementation code.' },
      { name: 'systematic-debugging', description: 'Finds the root cause of a bug before proposing any fix.' },
      { name: 'requesting-code-review', description: 'Prepares work for review before merging or finishing a feature.' },
      { name: 'receiving-code-review', description: 'Checks review feedback rigorously instead of agreeing or implementing blindly.' },
      { name: 'verification-before-completion', description: 'Runs verification commands and confirms output before claiming success.' },
      { name: 'finishing-a-development-branch', description: 'Decides how to integrate completed, tested branch work.' },
      { name: 'using-git-worktrees', description: 'Creates an isolated workspace with native tools or a git worktree fallback.' },
      { name: 'writing-skills', description: 'Creates, edits and verifies skills before deploying them.' },
      { name: 'diagnosing-superpowers', description: 'Investigates a session that went wrong and builds a useful bug report.' },
    ],
    code: [
      'skills/brainstorming/scripts/ — helper.js and start/stop-server.sh',
      'skills/systematic-debugging/ — condition-based-waiting-example.ts and find-polluter.sh',
      'skills/writing-skills/render-graphs.js',
    ],
  },
}

/** Skills and packages ready to install from GitHub. What is already here comes from useSkills. */
export const SKILLS: Plugin[] = [SUPERPOWERS, ...ANTHROPIC]
export const ITEMS = [...CONNECTORS, ...SKILLS]
