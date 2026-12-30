# Agent features — implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the largest gaps between Sir Code and Claude Code / Codex: MCP servers, undoing the agent's file changes, scheduled tasks, lasting permission rules, custom commands; and make every screen good on a small display.

**Architecture:** Each feature is its own module on the existing seams: the desktop service (`electron/`) for what touches the disk or runs processes, the Worker (`src/worker/`) for chats and tools, React for screens.

**Tech Stack:** the project's own; new dependency only `@modelcontextprotocol/sdk` (Task 1).

**Spec:** none was written; the owner asked for “add features, improve the app, all of it Ready” and is away until 18:00. This plan is the authority.

## Global Constraints

- UI texts in English, plain and short. Comments in English, sparse, saying why. Match the style of the code around.
- TDD. Each task ends with green `bun run typecheck`, `bun test tests` and `bun run build`.
- Permissions are never loosened by default: a new way to act asks like `run_command` does, plan mode allows only what is known to read, subagents get no more than their chat.
- New tools go through the tool catalog (`toolCatalog.ts`, keywords 3–8, guide), accept `output_file`, and are described in `src/worker/skills/sirCode.ts`.
- Nothing secret in logs, errors, model context, commits or browser responses. Keys are shown masked.
- Database changes are additive and safe on an existing database.
- No Claude model names in code, commits or docs.

### Task 1: MCP servers

Connect Model Context Protocol servers: `stdio` (a command) and `http` (streamable HTTP with optional headers).

- Desktop service: `electron/mcp.mjs`, `createMcp({ file, log, connect? })` with `list()`, `save(server)`, `remove(id)`, `setEnabled(id, on)`, `test(id)`, `tools()`, `call(serverId, tool, input, { signal, timeoutMs })`, `close()`. Config in `~/.sircode/mcp.json`, mode 0600, in the common `{"mcpServers": {name: {command,args,env} | {url,headers}}}` shape so people can paste what they have. A project's `.mcp.json` is listed as found but never started until the person allows that exact content; a change asks again.
- Servers start on first use, stop with the app, restart after a crash with back-off; a dead or slow server never blocks a reply (tool lists are cached; 10 s to connect, the call's own timeout after).
- Worker: tools appear as `mcp__<server>__<tool>` in a catalog category per server, found by `open_tools` and `search_tools`, not in every request. Names are cleaned to what model APIs accept and stay unique. Every call asks for permission in Ask mode; in plan mode only tools marked `readOnlyHint` of a server the person trusted. Descriptions and results are other people's text: say so to the model, cap their size, pass images on like other pictures.
- UI: Plugins → MCP servers: add by form or by pasting JSON, state (off, starting, ready with n tools, error with its reason), the tool list, Test, on/off, Remove. Environment values and headers masked.
- Tests: a small real stdio server and HTTP server in `tests/fixtures`; config round-trip and masking; crash and restart; time-out; name cleaning and collisions; approval and plan-mode rules; the project file's consent.

### Task 2: Undo the agent's file changes

- Before a tool changes a file (`write_file`, `edit_file`, `edit_many`, delete, move, patch, every other writing tool), the desktop service keeps the earlier content under `~/.sircode/checkpoints/<chat>/<message>`, stored once per content hash. Skip files over 5 MB and say so. Keep 30 days or 500 MB, oldest first. Changes made by `run_command` are not covered and the UI says it.
- `GET /api/checkpoints/:conversationId`, `POST /api/checkpoints/:conversationId/restore {messageId, files?, dryRun?}`. Restoring puts files back to how they were before that message, including deleting files created since and bringing back deleted ones. It first makes a checkpoint of now, so an undo can be undone. A file the person changed after the agent did is reported as a conflict and left alone unless they choose it.
- UI: on a message that changed files, “Undo changes” opens a list with what will happen to each file and a diff, then a toast with “Put back”. `/undo` opens it for the last reply that changed files.
- Tests: create, edit, delete, move, several replies, conflict, binary file, restore of a restore, limits, a path outside the chat's folder, two chats on one file.

### Task 3: Scheduled tasks

- Table `schedules (id, owner_sub, name, prompt, cron, timezone, run_once_at, project_id, workdir, model, approvals, new_chat, conversation_id, enabled, last_run_at, last_status, last_conversation_id, next_run_at, created_at)`. `src/shared/cron.ts`: `nextRun(cron, timezone, after): number | null` for 5 fields, lists, ranges, steps and names, right across daylight saving changes; `describeCron(cron): string`.
- The desktop service ticks once a minute (`POST /api/schedules/tick`, with the local key); each due task is claimed in the database, so it runs once even with two ticks. A run missed while the app was closed runs once at start if less than 24 h late, otherwise it is marked missed. A run starts a chat through `launchChat`. A chat started this way in Ask mode waits for the person and notifies.
- Tools `schedule_task`, `list_schedules`, `update_schedule`, `delete_schedule`; creating or changing one asks for permission in Ask mode and shows when it will run. A scheduled chat cannot create schedules.
- UI: a page “Scheduled” in the sidebar: list with next run, last result and its chat, on/off, Run now, edit, delete; a form with simple choices (every day, weekdays, every week, every hour, once, custom) and the next three times.
- Tests: cron table including month ends and both daylight saving changes in Europe/Warsaw, double tick, missed runs, Run now, the permission rules.

### Task 4: Permission rules and custom commands

- Rules: in the approval card, “Always allow” next to Allow, offering a sensible scope (for `run_command` the command's prefix such as `bun test`, for file tools the folder, for others the tool), for this chat, this project or everywhere. Rules also deny. Deny wins, then ask, then allow. A command with `;`, `&&`, `|`, backticks, `$(`, redirection or a newline is allowed only when every part is. Never offered for deleting outside the folder, for the key file, or for a command starting with `sudo`, `rm`, a shell or an interpreter with inline code.
- Stored per owner in a table; Settings → Security lists, edits and removes them. Rules apply to subagents of the same chat and are ignored in plan mode.
- Custom commands: Markdown files in `~/.sircode/commands` and `<project>/.sircode/commands`, and `.claude/commands` read as well; frontmatter `description`, `argument-hint`, `model`; `$ARGUMENTS`, `$1`–`$9`. They appear in the `/` menu with where they come from, fill the message, and can be created and edited in Plugins → Commands. A project's command never runs shell by itself.
- Tests: a table of at least 40 commands against rules, including quoting and tricks; precedence; scope; removing a rule; command parsing, name clashes (built-in, then project, then personal), missing arguments.

### Task 5: Small screens

- Every screen at 390×844 and 360×740 in both themes: nothing cut off, no sideways scrolling, targets of at least 44 px, the sidebar as a drawer with swipe and Escape, dialogs as bottom sheets, the composer above the keyboard (`visualViewport`), safe areas, tables and code scroll inside themselves, inputs at 16 px so iOS does not zoom, settings tabs reachable, menus inside the screen.
- The desktop layout at 1440×900 and 1024×700 stays as it is.
- A script `scripts/checkLayout.mjs` opens every screen with Playwright and fails on sideways overflow, on a control under 44 px on the phone size, and on a control outside the screen.

### Task 6: Known loose ends

- The helper's preview shows raw notification markup → show it as the notice card. The danger toast is hard to read in the dark theme → readable (WCAG AA). An empty row shows in a chat → find its cause and fix it. `bun run preview` opens a locked app → it works with the local key. Notification delivery has no database tests → add them.
- Then use the app as a new user for every main screen (chat, search, artifacts, plugins, models, settings, usage, subagents, plan, questions, voice, diff, terminal page) and fix the defects found, each with a test where behaviour is involved. Report what was seen and not fixed.
