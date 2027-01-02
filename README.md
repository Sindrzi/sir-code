# Sir Code

A local chat app: conversations in a sidebar, streamed replies rendered as
Markdown, a model picker, stop and regenerate, and a daily reply limit. No
account or sign-in is required. Conversations, memory and settings stay in the
local D1 database and belong to one local user.

Most customisation is one file: `src/shared/config.ts` holds the name, the
assistant's instructions, the models people may pick, the limits and the
suggestions on an empty chat.

## Run it

```sh
bun install
bun run dev        # prints the link to open, with local D1 (Miniflare)
bun run desktop    # the same app in its Electron window
bun run build      # dist/client (assets) + dist/ai_chat/index.js (Worker)
bun run preview    # the built app; prints its link too
```

In a browser, open the link that `bun run dev` prints: it carries this
computer's key, and a tab without it only says "Sir Code is locked". The desktop
window needs no link.

The app opens straight into the chat. It seeds one sample conversation on the
first run and shows a setup card until a model API is connected.

## Installers and updates

People install Sir Code with `Sir-Code-Setup-x.y.z.exe` or `.msi` from the
[releases](https://github.com/sindrzi/sir-code/releases); neither needs bun, the
source or a terminal. The `.msi` runs the `.exe` without questions, for tools that
install many computers. Neither is signed with a paid certificate, so Windows
shows "unknown publisher" at the first start.

On a Mac with Apple's own chip (M1 or later) it is the `.dmg`: drag the app to
Applications. It has no paid Apple certificate either, so macOS stops the first
start: open System Settings, Privacy & Security, and press "Open Anyway". After an
update macOS may ask again for the microphone, screen recording or the keychain.
There is no version for Intel Macs, because the library behind search by meaning
has none.

On Linux (64-bit Intel or AMD) `Sir-Code.AppImage` runs without installing: allow
it to run as a program (`chmod +x`) and start it; it puts itself in the menu. The
`.deb` is for Debian, Ubuntu and their relatives: `sudo apt install ./Sir-Code-x.y.z.deb`.

- `bun run package` builds what the system it runs on installs, into `release/out`;
  `--dir` stops at the unpacked app. `scripts/package.mjs` puts together what the app needs,
  `build/electron-builder.mjs` describes the installers and `build/installer.nsh` has
  their own pages: a desktop shortcut, "Update automatically", and what to keep when uninstalling.
- To release: raise `version` in `package.json`, write its part in `CHANGELOG.md` and
  merge into `main`. `.github/workflows/installers.yml` builds, tries everything on a
  real Windows (`scripts/tryInstaller.mjs`), macOS and Linux (`scripts/tryUnix.mjs`)
  and publishes the release.
- An installed copy runs the built Worker itself (`electron/server.mjs`) at
  `localhost:41730` and keeps its database in `%APPDATA%\Sir Code\data` (`~/Library/Application Support/Sir Code/data`
  on a Mac, `~/.config/Sir Code/data` on Linux); an `.env`
  for model keys may stand in `%APPDATA%\Sir Code`. At the first start it offers the
  chats of a copy that ran from its source folder (`electron/moveData.mjs`), which
  stay there too. Before a new version opens the database, it keeps one copy in
  `data\backup`.
- `electron/updates.mjs` looks for a new release at the start and every six hours.
  With automatic updates it also downloads, and installs when the app quits. macOS
  updates only apps with a paid certificate, so there `electron/macUpdater.mjs`
  downloads, checks and swaps the app itself. The `.deb` is installed only from
  "Restart and install", because the system asks for the password.
- Closing the window leaves the app in the tray (`electron/background.mjs`): replies,
  scheduled tasks, the phone and a voice conversation go on. `--hidden` starts it
  without its window, `--quit` ends the one that runs; the start with the computer and the installer use them.
- On a Mac and on Linux, Settings, Data, "Uninstall" removes the app
  (`electron/uninstallApp.mjs`). Uninstalling keeps everything unless the person clears a box
  (`electron/uninstallData.mjs`). Files in the workspace are never removed.

## Model providers

The built-in API is OpenCode Go (`https://opencode.ai/zen/go/v1`): put your Go
key in `OPENAI_API_KEY` in `.env`. Every request identifies the app with its own
user agent and a stable `x-opencode-session` per conversation, as Go requires.
Any other provider can be connected under Settings → AI providers (OpenCode
pay-as-you-go, OpenAI, Anthropic, OpenRouter, Groq, DeepSeek, Mistral, xAI,
Together or a local OpenAI-compatible server). A ChatGPT plan can also be
connected from the desktop app.

The desktop app keeps the keys of connected providers and search APIs, and the
tokens of sign-ins, in the system's key manager under "Sir Code": Credential
Manager on Windows, Keychain on macOS, the Secret Service (GNOME Keyring,
KWallet) on Linux. The database has only the entry's name and the key's last four
characters. Keys of an earlier version are moved at the first start, each read
back before it leaves the database. Without a key manager, while it is locked,
and in the browser version they stay in the database as plain text; Settings → AI
providers says where they are and why, and removes all of them. A GNOME keyring
that ends with the session counts as none. The names of the entries begin with an
id of the database, so two copies of the app keep theirs apart; one that cannot be
deleted at once is deleted when the key manager can be reached again. This protects
from other people, copied files and backups. A program that runs under the same
account can still ask Windows and Linux for them.

- `electron/keyStore.mjs` talks to the key manager and splits long values,
  `src/worker/keyStore.ts` moves keys and reads one when a call needs it. It is in
  memory for ten minutes at most. No tool, page or phone can ask for a key.
- Tests use the stand-in of `tests/keyStoreFixture.ts`. Under `bun test` the real
  one opens only with `SIRCODE_REAL_KEY_STORE=1`, which writes into yours.

Keys stay on the server or desktop process. Never ask for a key in chat, print
it, log it, commit it, or put it in browser code. The app only tells the browser
whether a key is configured.

`OPENAI_BASE_URL` optionally points the built-in API at another
OpenAI-compatible endpoint. Do not add a `.dev.vars` file: when one exists,
Wrangler stops reading `.env` and `.env.local`.

### Claude Agent

Claude Code, installed and signed in by the person, can write the replies of a
chat. Sir Code starts it through the Claude Agent SDK, shows its steps, and asks
for its tools by its own modes and rules. It is not part of the installers, and
Sir Code never opens its sign-in or keeps a token of it. Until Anthropic's
permission for other apps is settled it is off; `SIRCODE_CLAUDE_AGENT=1` or
`{"enabled":true}` in `~/.sircode/claude-agent.json` turns it on for yourself.

- `electron/claude-agent.mjs` finds and runs it, `src/worker/claudeAgent.ts` is
  the reply. `claude_turns` links a message to its place in Claude Code's record.
- "In Claude's cloud" (`electron/claude-cloud.mjs`) runs `claude --cloud` in a
  pseudo terminal to start a session, and `claude -p … --cloud=<id>` to write to
  it. Answers stay on Claude's page: there is no documented way to read them.
- Tests use the real program with a stand-in API, and never an account.

### Voice and quick decisions

Settings → Voice chooses what speaks and what listens, each on its own. On this computer both are free: the system's voices speak, and Whisper listens after one download (250 or 760 MB). Through an API they use a connection marked "Audio" or OpenCode's speech models. Those are paid from the OpenCode balance; a Go plan does not include them.

Dictated words appear in the message box while you speak and are checked once more at the end. Through an API that takes more requests; Settings → Voice → "Show text while I speak" turns it off.

The agent's `decide` tool asks Jev and other decision models typed questions about texts, files and images. These are part of OpenCode Go.

## Projects

A project holds many chats that share a folder, instructions, memory and
secrets. Make one with + beside Projects in the sidebar, in the search
(Ctrl + K), or where a new chat chooses its project, above the message box. A
chat moves between projects with "Project…" in its menu.

A project's page (`/projects/<id>`) lists all its chats, and edits its
instructions, its `SIR.md` files and its secrets. A chat's own folder wins over
its project's. Deleting a project keeps its chats, but not its secrets; the
folder on disk is not touched. A chat without a folder of its own may then use
the whole computer, so the question says so.

## SIR.md and AGENTS.md

Standing instructions live in files, the way CLAUDE.md works in Claude Code.
Every reply starts with these, the closest one last and winning:

1. `~/.sircode/SIR.md` (and `~/.sircode/AGENTS.md`): yours, for every chat.
2. In each folder from the disk's root down to the chat's folder: `SIR.md`,
   `.sircode/SIR.md`, `AGENTS.md` and `SIR.local.md`. The last is personal; add
   it to `.gitignore`. Upper or lower case does not matter.

A chat in a project that works in another folder has the project's files too,
before those of its own folder. A folder that is gone is named in `/context` and
`/memory`.

`@docs/style.md` in one of them loads that file too. Paths are relative to the
file they are in, absolute, or start with `~/`; quote one with spaces
(`@"my notes.md"`). Imports go five levels deep and are ignored inside code. A
project's file can only import from its own repository; anything outside it is
listed as blocked by `/memory` and not loaded. Your own file may import from
anywhere in your home folder. `.env` files, keys and binaries are never loaded.
HTML comments on their own lines are left out. A file is cut at 40,000
characters and all of them together at 120,000.

A `SIR.md` or `AGENTS.md` in a subfolder is added when the agent first reads or
edits a file there in a reply.

`/init` studies the project and writes or improves its `SIR.md`. `/memory` shows
the files a chat follows and edits them; Settings → Memory has the same list.
`/context` has them under Files, each with its size.
The search is `electron/projectMemory.mjs`, the prompt text
`src/worker/projectMemory.ts`.

## Permission rules

"Always allow" on an approval, or Settings → Security, keeps an answer for a
chat, a folder or everywhere. A block wins, then ask, then allow.

- `src/worker/rules.ts` decides every tool call of a chat and its helpers, after
  plan mode and before the approval. What it cannot tell for sure, it asks.
- `src/worker/commandRules.ts` reads command lines: strictly for allow (`sh` and
  `cmd.exe` must agree on every part), broadly for block and ask. A `*` covers
  plain words and the options in `HARMLESS`; every other option asks.
  After a package manager it is taken only behind a task such as `test` or `run x`.
  `tests/commandRules.test.ts` holds the table; add a line there for a new trick.
- The rules are in the `permission_rules` table. No tool of the agent changes them.

## Secrets

When the agent needs an API key or a password, it opens a popup
instead of asking in the chat. You can change every field: name, type, host,
header, where it belongs. Add the secret or decline; the agent is told which, and
the chat shows it. Closing the popup leaves a line above the message box that
opens it again. The value goes to the desktop app, and
the agent only ever sees `[secret NAME]`. Settings → Secrets lists them all and
lets you add one yourself. A secret belongs to a chat, a project or everything;
deleting the project or chat deletes it. A project that had secrets stays while
the desktop app cannot delete them.

- **Use.** A command or terminal gets a secret as a variable when the agent
  names it. `http_request` adds it for one exact host, over HTTPS. A `.env` file
  is written only after a yes, and is added to `.gitignore` first.
- **Asking.** Each use asks, in Guarded too and whatever your rules allow,
  unless you tick "Use it in Guarded without asking" for that secret. Auto mode
  never asks. Plan mode uses none.
  A terminal that got a secret is there for its own chat only, and writing to it
  asks again.
- **Old values.** What you replace or delete stays sealed, only so that it is
  still hidden where a file or log has it (`[old secret]`). "Forget old values"
  in Settings → Secrets drops them.
- **PIN.** You choose it with the first secret. It is needed to show, copy,
  change or delete one. A phone asks for it once, then for its own lock. It
  cannot be recovered: forgetting it means deleting all secrets.
- **Storage.** `~/.sircode/secrets.json`, sealed with the system's key store. A
  computer without one uses a key file in the same folder, and the page says so.

What it cannot do: a program that gets a value can read it and send it
elsewhere, and any program running under your account can ask the system to open
the sealed values. Hiding values in output is a safety net, not a wall, and does
not reach a value drawn on a screenshot. In Guarded or Auto mode, a command can still change a
value on the way, for example turn it around, and so get it past the mask: use
Ask for work you do not trust. To keep a key from programs
altogether, give it a host and turn off "Programs may get it as a variable".

## Commands

A Markdown file becomes a slash command that fills the message box:
`~/.sircode/commands/<name>.md` for you, `.sircode/commands/<name>.md` in a
project, and `.claude/commands` in both. Front matter: `description`,
`argument-hint`, `model`. In the text, `$ARGUMENTS` and `$1` to `$9`. With one
name, a built-in command wins, then the project's, then yours. A command never
runs anything and carries no permissions.

## Skills

A skill is a procedure in Markdown that the agent opens when a task fits. They
work like the tool catalog: the prompt names only skill categories with a count,
`open_tools` lists one, `search_tools` finds skills with the same ranker as
tools, and `read_skill` opens one, or a section or file of it.

- Built in: `src/worker/skills/`, registered in `src/worker/skills.ts`.
  `sir-code` explains the app; its lists come from the code, and
  `tests/sirCodeSkill.test.ts` fails when a command, tool, model, provider,
  shortcut, settings page or model error is missing.
- Yours: `~/.sircode/skills/<name>/SKILL.md`. A project's:
  `.sircode/skills/<name>/SKILL.md`. Front matter: `description`, and optionally
  `category`, `keywords` and `disable-model-invocation: true` (only started by
  you, with `/<name>`).
- Installed from a public GitHub repository in Plugins → Skills: a pinned
  commit, saved to `~/.sircode/skills` with its source and licence. Nothing in a
  package is run, and a skill grants no permissions.

A name never replaces a built-in one silently: the other goes by `project:`,
`my:` or its package, such as `superpowers:brainstorming`. Turning a skill off in
Plugins → Skills hides it from the agent. The files are read by
`electron/skillFiles.mjs` and installed by `electron/skillPackages.mjs`.

## Your phone

The phone app works in three ways, and Settings → Where it works changes between
them. Each has its own chats, keys and settings.

### On the phone itself, as a guest

No account and no computer: the whole agent runs in the app, with your own key of an
AI provider. Chats, projects, memory, web search, pictures, documents, charts, web
pages and short Python programs work; commands and folders of code do not. Your
messages go to your provider and to nobody else, and what the agent looks for on the
web to Exa, or to the search API you add in Settings → Search.

- The chats and keys are only on the phone. Deleting the app or losing the phone
  loses them; they are not in Android's backup. A chat can be exported. All files of
  the chats together may take 500 MB.
- The keys are encrypted, and what opens them is in the Android Keystore.
- Android puts an app to sleep soon after you leave it. A reply then pauses and goes
  on when you open the app.
- Who signs in later can bring the chats along (`src/app/remote/bring.ts`): a copy
  goes into the account, with pictures, files and projects. Keys, memory and settings
  stay with the guest. It can be done again at any time. Nothing in the account is
  lost: a chat that went on in both is kept twice.

It is the same code as in the cloud and on the computer (`src/worker/`), in a worker
of the page with SQLite in the page's own storage: `mobile/src/engine.ts` and
`src/worker/phone/`. Android can empty that storage when the phone is almost full, so
a second copy of the database is in the app's own files.

### In the cloud, with an account

The agent works at the service: chats, web search, pictures,
documents, charts and web pages, but no commands and no folders of code. You add
the keys of your AI providers on the phone; the service keeps them encrypted, uses
them, and can read the chats it answers. Replies go on for two minutes after the
app is closed, and then when it is open again.

In both, short Python programs run on the phone (`src/app/remote/python.ts`), in a frame
without an origin and without network that gets only copies of the chat's files.
Python comes with the app; a package such as pandas or python-docx is downloaded
once, and used only when its hash is the one the app knows. There are no other
programs there, so no ffmpeg.

The service is `src/worker/cloud/`, and `cloud/README.md` says how to run it.

### With your computer

The phone shows the same Sir Code that runs on your computer: the same
chats, tools and most settings. It is off until you turn it on.

1. In the desktop app open Settings → Phone and turn it on.
2. Choose Connect a phone and scan the code with the phone app. The code works
   once, for two minutes.
3. Both screens show the same six digits. Choose Allow on the computer.

The phone reaches the computer through a relay that only sees encrypted bytes:
one that Sir Code opens itself on port 4320, for the same Wi-Fi or Tailscale, or
your own on Cloudflare (`relay/README.md`). A reply goes on when the connection
breaks, and the phone joins it again. While the computer is off, the phone shows
the last 20 opened chats for reading.

A yes to a tool, or to Guarded or Auto mode, asks for the phone's own lock first.
On the computer you can forbid both from phones altogether, and allow commands typed
with `!`, which are off. A phone never sees API keys, never changes providers,
rules or skills, and does not start a scheduled task by hand. It also cannot
move a chat to another folder or project, change a project's folder and
instructions, or delete a project. For a new chat, project or scheduled task it
can only name a folder the computer knows: one that is open or saved there, or
one below it, and never one of Sir Code's own. Remove a phone under Settings → Phone: it is cut off at once, what
it started stops, and the chats kept on it are deleted once it hears of that.

The Android project is in `mobile/`; its README says how to build and install
the APK. In a browser, `?phone` after the address of the development server
shows the phone's screens.

`electron/remote/` is the computer's end, and `routes.mjs` there lists what a
phone may ask for; `tests/remoteRoutes.test.ts` fails when a route of the server
is not on it. `tests/remoteEndToEnd.test.ts` goes from pairing to removal.

## Account and sync

At the first start you go on as a guest or make an account. As a guest everything
works as it did: the chats are on this computer, and nothing of them is anywhere
else. An account can be made at any time, in Settings → Account.

The same chats on several computers, one place at a time (Settings → Sync):

| Place | Who can read the chats there |
| --- | --- |
| Your account: signing in with Google, Apple or a code by e-mail | The chats are encrypted, but the service has the key. Whoever runs it could read them. |
| Wi-Fi: one computer keeps them, the others enter its code | Only computers with the code. It works while both are on, in the same network, on port 4321. |
| A folder, also one that Google Drive, OneDrive, iCloud or Dropbox keeps the same | Only who has your password for the chats. |
| WebDAV, as in Nextcloud | Only who has your password for the chats. |
| S3 storage, as Cloudflare R2 | Only who has your password for the chats. |

- Messages with their pictures, titles, the model, pins, the archive and the name of
  the project go along. API keys, secrets, connections, permissions, folders and
  the files of your projects do not.
- A round runs every minute, every five while the window is hidden. A chat that
  works waits.
- A chat continued on two computers at once is kept twice; the copy has the name of
  the other computer. A deleted chat is deleted everywhere, unless someone wrote
  in it after that.
- Nobody can bring the password back. The chats on your computers stay.

`electron/sync/` has all of it: `engine.mjs` and `fuller.mjs` compare and decide, `stores.mjs`,
`lan.mjs` and `account.mjs` are the places, `seal.mjs` encrypts. The service behind
the accounts is `src/worker/cloud/`; `cloud/README.md` says how to run your own.
A build knows its address from `service` in package.json. While that is empty, the
app says that accounts are not open yet.

## Chat and Code

A new chat is one of two kinds, chosen above its first message. It keeps its kind.

- **Code** works as the rest of this page says: in a folder or on the whole
  computer, with commands, terminals, the browser and git.
- **Chat** has files, web search, pages and documents, pictures, OCR, speech,
  your history, notes and helpers. It has no commands, programs, browser or
  control of the computer. Its files are in `chats/<chat id>` in the workspace
  and nothing else is open to it, in every mode and whatever it is told by a page
  it reads; the file service itself refuses the rest. Writing its own files does
  not ask. In a project it has the instructions and memory, not the folder or its
  `SIR.md`. Your MCP servers and own tools are there too, with their usual
  questions: those do what they do on your computer.

Chats that an agent makes are of its own kind. Giving work from a Chat to a Code
chat asks you. Claude Agent needs Code.

## Modes

- **Ask** asks before each tool that changes something.
- **Guarded** runs tools without asking, but still asks about secrets not marked
  for it, your own ask rules, `.env` files with secrets, the places below, making
  your own tools and things that reach further than the chat.
- **Auto mode** (`/auto`) asks about nothing, uses every secret and goes to every
  path. Only your block rules and Sir Code's own key files still stop it, so a
  mistaken or misled agent can delete files or send keys away unasked.
- **Plan** only reads.

## Guarded and the chat's folder

In Ask mode a path outside the chat's folder is asked about. In Guarded it is not,
for replies and helpers: files, commands, terminals and downloads. Three places
are asked about in every mode, also through links and also in a chat with no
folder: `.sircode` folders outside the chat's own, the desktop app's data folder
and the server's `.wrangler`. What steers every chat from your own
`~/.sircode` (`SIR.md`, `AGENTS.md`, `commands`, `skills`, `tools`) is not changed
without a question in any chat, also one whose folder is `~`; reading it there is
free. Asked about are also commands that ask the system's key manager
for the entries of "Sir Code". `electron/protectedPlaces.mjs` alone decides that,
for tools, folders to start in, moves and deletes of a folder above, previews and
commands that name the last two. Commands that could reach the keys in a
`.sircode` folder are judged by `src/shared/keysFolder.ts`. The key files
themselves no tool opens, and a search from above leaves the places out. What
Auto opens outside the folder is shown in the sidebar until the chat leaves Auto.
An HTML page comes with the files at or below its own folder, unless that is the
home folder, a drive's root or a folder that holds one of the three places.
Block and ask rules hold everywhere; which fields of a tool are paths is listed
in `src/worker/toolPaths.ts`.

For commands it is a net, no wall. It holds for paths that are written out, also
in a quoted script, and for links, wildcards and plain variables, and it follows
a plain `cd`. A folder above one of the places asks only as a whole argument of a
command that copies, moves, packs, deletes or searches files. A line that
computes a path while it runs is not seen, nor what a script or program does by
itself. That is accepted: every further rule brought questions about ordinary
lines. Those are listed in `tests/ordinaryLines.ts`, and none of them may ask.

## Undoing file changes

Before a tool changes a file, `electron/checkpoints.mjs` keeps the earlier content
under `~/.sircode/checkpoints`, once per content, for 30 days and 500 MB at most. Of
what a change left there, a clean-up keeps only a digest of each line, made with a
random key of that store, to tell later whether a line somebody wrote is still in
the file; files with secrets are left out. **Undo changes** under a reply, or
`/undo`, lists what will happen to each file and puts them back to how they were
before that reply; **Put back** takes the undo back. A file changed since by anybody
else is a conflict and is left alone unless ticked. Files outside the chat's folder,
which Auto changes without asking, are listed as such and left alone unless ticked.

A command writes past the tools, so `electron/commandChanges.mjs` looks at the
chat's folder before and after it. What changed counts with the reply that
started the command, also when it ends in the background. An undo deletes a file
only when the look before proves that the path was absent and the file is younger
than that look. These wait for a tick instead: a change made while two replies'
commands ran or after a command ran for a minute, a file that is older than the
command, and an archive. So does everything new that commands left until
something went that no undo brings back, as it may be the last copy
(`electron/losses.mjs`): a file that is too large, a secret, a file in a folder
that is not entered, or work only git held, such as a stash that was dropped.
It may go in a later command, or by the person's own hand while the app runs. A
file keeps waiting through later changes, until it is back at what it was or git
has its content. What tools make again (`node_modules`, `dist`, `build`, caches,
logs, lock files; `MADE_AGAIN` in `electron/fileStates.mjs`) and the app's own
files never make anything wait. Nor does what goes from a folder that git ignores,
even when no undo brings it back: it counts as made again. A file that git ignores
by itself, outside such a folder, does when it is removed. Without git, a change in
`.wrangler/tmp` or `.wrangler/state` makes nothing wait, but removing `.wrangler` or
its `state` does.

Text that a person adds to a file by hand counts as gone once a line of it is no
longer in that file. Emptying a file or taking a line out by hand adds nothing that
could go: that file waits, but no other one does when a later change puts the text
back. An undo then does not take it out again.
A folder with over 5,000 entries or 100 MB, or one that takes over 2 seconds to
look at, is not compared, and the reply says so.

Not covered: files over 5 MB, files that hold secrets (they only go back by a
move), files outside the chat's folder that a command changed, `.git` (undoing a
`git` command puts the files back, not the commits or the index), live terminals
and other programs. Installed, built and cached folders such as `node_modules`
and `dist` are not entered: a rename of one goes back, its content does not, and
an undo never deletes one. `build`, `target`, `out`, `coverage` and `vendor` are
among them outside a git repository, or when git ignores them. A file
that says what a secret file says is a secret too. Not noticed: a file outside
the chat's folder that a command moved in and rewrote (`mv`, then `sed -i`), or
copied and then deleted there, and a part of a file put into another one whose
first place somebody changes after the command. An undo deletes what came of it,
and **Put back** has that for 30 days.

Tools must write through the functions of that module, never through `node:fs`;
`tests/checkpointTools.test.ts` fails for a new tool that is not listed there.

## MCP servers

Roblox Studio, Blender and Perchance have their own cards under Plugins → Connectors, with
the setup steps and a Connect button. Perchance is an unofficial way to your
own perchance.org/api-gen page over a public broker: others can read what is
sent and can answer in the page's place. Its tools are ping, image, text, agent
and manage (status, limits, styles, cancel, resend and the page's help).

Plugins → MCP servers connects Model Context Protocol servers: a program
(stdio) or an address (streamable HTTP). They are kept in `~/.sircode/mcp.json`
in the common `{"mcpServers": {…}}` shape, readable only by you, and no file tool
of the agent opens it. The app shows keys masked.

- `electron/mcp.mjs` decides what may run and keeps it running: a server starts
  on first use, comes back after a crash with growing pauses, and never holds a
  reply longer than ten seconds. Tool lists are kept in `~/.sircode/mcp-tools.json`.
  `mcpConfig.mjs` reads and masks settings, `mcpConnect.mjs` talks to one server.
- A program gets the basic environment and its own variables, never Sir Code's
  keys. It is ended together with everything it started.
- A project's `.mcp.json` is only listed until you allow those exact settings.
- `src/worker/mcp.ts` turns the tools into catalog categories (`mcp/<server>`),
  named `mcp__<server>__<tool>`. Every call asks in Ask mode; plan mode takes only
  read-only tools of a server you trust for that.

## Own tools

Plugins → Own tools holds tools you made: an API described by its address and
actions, or a JavaScript or Python program. Make one there, or ask the agent. A
tool is a folder with a `tool.json` and perhaps a script, in `~/.sircode/tools/`
for every chat or in a project's `.sircode/tools/`. It names secrets, never values.

- `src/shared/ownTools.ts` says what a tool may look like; the form, the agent and
  the service use the same rules.
- `electron/ownTools.mjs` keeps and runs them. A tool runs only in the exact
  version you allowed: a hash of its files in `~/.sircode/own-tools.json`, which no
  file tool of the agent opens. An edit on disk needs your OK again.
  "Always allow" is tied to that version as well.
- `src/shared/ownToolRequest.ts` builds an API request, so the question shows the
  address that is asked; `electron/ownToolCall.mjs` sends it: https only (http on
  this computer), never to Sir Code itself, the secret only to the base address, and no
  redirect from outside into your own network.
- A program runs with your rights, in the chat's folder, for 60 seconds unless it
  says otherwise. It is not sandboxed. Stopping it ends what it started as well.
- `src/worker/ownTools.ts` turns them into categories (`own/<tool>`), named
  `own__<tool>__<action>`. Every call asks in Ask mode, one with a secret in Auto
  too, unless you let that secret be used there. Plan mode takes only reading
  actions of an API tool without a secret that you trust for that. Making, changing and deleting ask in every mode, at the computer only.

## Where things are

- `src/shared/config.ts`: name, tagline, system prompt, `MODELS` (the picker
  and the server-side allowlist), `DEFAULT_MODEL`, `DAILY_MESSAGE_LIMIT`,
  context and length caps, suggestions, provider presets.
- `src/worker/` is the Hono API. `ai.ts` talks to OpenAI-compatible endpoints
  (capabilities, streaming, error mapping). `routes/chat.ts` is one turn: it
  checks the limits, stores the question, streams the reply as server-sent
  events and stores it when done, keeping a stopped reply's partial text.
  `routes/conversations.ts` lists, renames and deletes chats;
  `routes/account.ts` serves `/me` (capabilities and today's usage) and
  `/models`. `db.ts` owns the schema, `auth.ts` the local identity (with an
  optional existing session) and `seed.ts` the sample conversation.
- `src/worker/schedules.ts` runs scheduled tasks. The desktop service
  (`electron/schedule-ticker.mjs`) calls `POST /api/schedules/tick` once a
  minute; `src/shared/cron.ts` works out the times.
- `src/app/` is the React app. `pages/Chat.tsx` is the thread and composer;
  `lib/turn.ts` holds the reply in flight; `lib/stream.ts` reads the event
  stream; `components/Markdown.tsx` renders replies (no raw HTML, links open
  in a new tab); `components/ui.tsx` holds the primitives.
- `src/styles.css` holds the design tokens and reply typography. Everything
  rounded is a squircle via `corner-shape`; true circles use the `round` class.

## Security notes

Sir Code's window, app server and file service share a random key in
`~/.sircode/local-key`, made on the first start. `/api` and the file service on
port 4319 answer only with it, so web pages, other people on the computer and
programs that merely know the port are refused. It does not stop a program
running under your own account: that one can read the file. The key is never in a
build, so a built Worker keeps `/api` closed until `SIRCODE_LOCAL_KEY` is set
for it; `bun run preview` does that when it starts.

Every `/api/*` route is scoped by `owner_sub`, which is the local user unless an
optional session is present; mutations must also be same-origin. The Worker refuses
any model that is not allowed, caps messages at `MAX_MESSAGE_CHARS`, has the
chat's model sum up a conversation before its window is full (`compact.ts`), and allows
`DAILY_MESSAGE_LIMIT` replies per UTC day (none for a guest on the phone). Personalised responses are
`Cache-Control: private, no-store`.
