# Project secrets and project pages

**Why.** An agent that builds an app needs keys and passwords, and the person must
never paste one into a chat. The agent opens a form instead; the value goes
straight into a store that neither the model nor the chat ever sees. Projects
hold many chats and share folder, instructions, memory and secrets.

**Asked for by the owner:** a tool that opens a form with the agent's suggested
name, where the person can change everything; the value hidden from the AI and
everybody; reading it back only with a PIN on the computer, fingerprint or phone
lock on the phone; secrets belong to the project; adding by hand; the kinds and
fields a cloud coding agent offers; projects with many chats like other agent apps.

## A secret

`{ id, scope: project | chat | all, scopeId, name, label, kind, host, header, prefix, username, env, withoutAsking, note, createdAt, updatedAt, usedAt }` plus the value.

- `name`: an environment variable name, `^[A-Z_][A-Z0-9_]{0,63}$`, unique in its scope. Names that change how
  programs load code or find things (PATH, NODE_OPTIONS, LD_*, DYLD_*, PYTHONPATH, HOME, SHELL, *_PROXY and alike) are refused.
- `kind`:
  - `bearer`: API key or token. Sent as `Authorization: Bearer …`; header and prefix can be changed (`X-Api-Key`, no prefix).
  - `basic`: username and password. As variables: `NAME_USERNAME` and `NAME_PASSWORD`.
  - `value`: any text, also several lines (a connection string, a private key). Only a variable.
- `host`: one exact host name, optional; no scheme, path, wildcard or IP. With it the key is added to `http_request` calls to that host.
- `env`: programs may get it as a variable. `withoutAsking`: Auto may use it without a question; off by default.
- Looked up as chat, then project, then all.

## Where it lives

`electron/secrets.mjs` in the desktop service, file `~/.sircode/secrets.json` (0600, written atomically). Values are sealed with Electron
`safeStorage`; without it (the dev server's stand-in, Linux without a keyring) with a random key in `~/.sircode/secrets-key`, and the page says so.
Each record names its seal, and one that cannot be opened here says "Open the desktop app to use this". Never in D1, logs,
messages, exports, checkpoints or error texts. File tools and commands of the agent are refused these two files as they are the other private ones.

## Who may see the value

- No route returns a value except `reveal`, which needs an unlock token.
- PIN: 4 or more characters, set with the first secret, kept as a salted scrypt hash. `unlock` gives a token for 5 minutes, held in memory only.
  After 5 wrong tries: wait 30 s, doubling up to an hour, kept over restarts. Reveal, change, replace and delete need the token; adding a new one does not.
  Forgotten PIN: delete all secrets and start over.
- Phone: the first time it asks for the PIN and keeps it in the phone's key store; later each use asks for fingerprint or phone lock, then sends the PIN.
  The computer always checks the PIN itself. Under "never Auto" a phone cannot turn on `withoutAsking`.
- A revealed value hides after 30 s. Copy clears the clipboard after 60 s if it still holds the value.

## How the agent uses it

- `request_secret { name, label, kind, host?, header?, prefix?, username?, note }`: opens the form above the composer and waits like `ask_questions`.
  Everything is editable, also the name and where it belongs. The answer to the model holds name, kind, host and scope, or "not now". Not in scheduled runs or helpers: they get an error that tells them what to report.
- `list_secrets`: names, kinds, hosts, never values.
- `http_request`: a secret whose host matches exactly is added over https and replaces the same header. Redirects to another host lose it.
- `run_command`, `terminal_start` and the tool that starts a preview server take `secrets: [names]`. Each such call asks, also in Auto and also when an always-allow rule covers the
  command, unless every named secret has `withoutAsking`. Plan mode refuses. The card names the secrets.
- `write_env_file { path, secrets }`: writes or updates those lines in a `.env*` file inside the chat's folder, always asks, adds the file to `.gitignore` first, and says that the value is then on disk in plain text. Checkpoints do not keep its content.
- Everything the service gives back to a tool (output, tails, logs, terminal, files, search hits, errors) passes one mask that replaces every known value, also as base64, base64url, URL-encoded, JSON-escaped and as `user:password` in base64,
  with `[secret NAME]`. It works across chunk borders. Values under 4 characters cannot be hidden and are refused. A write or edit that contains such a mark is refused, so a masked file cannot be saved over the real one.
- The system prompt says: never ask for a key in chat; use `request_secret`. When the person pastes one anyway, suggest moving it and replacing the key.

**Honest limits, shown in the form in one line and in the README:** a program that receives a variable can read it and could send it elsewhere; the mask is a safety net, not a wall. A host-only secret (`env` off) never reaches a program. Programs under the same account
can ask the operating system for the sealed values. A value drawn on a screenshot is not masked.

## Pages

- Popup over the chat (changed on 2026-12-23 at the owner's wish, first a card over the composer): name, label, kind, value (hidden, with a show button for what is being typed), host, header and prefix, username, where it belongs, the switches, note from the agent. Add secret / Decline; closing it leaves a line over the composer that opens it again. The agent and the chat are told "Secret added: NAME" or "Secret request declined: NAME". With the first secret also "Choose a PIN" twice.
- Secrets page: in the project page, and Settings → Secrets for all scopes. Add, show, copy, edit, replace, delete.
- `/projects/:id`: name, folder, New chat, and tabs Chats, Instructions, Memory, Secrets. `/projects` lists them. The sidebar has a Projects section with New project, collapsible groups and a menu per project; a new chat can choose its project in the composer; moving a chat stays.
- Deleting a project says how many secrets go with it and deletes them.

## Approaches weighed

1. **Store in the desktop service, sealed, variables plus host injection plus mask** (chosen): works with ordinary programs; limits stated above.
2. A local proxy that swaps placeholders in every request, as cloud sandboxes do: hides values from programs too, but needs an own certificate authority on the person's computer. Not now.
3. Only `.env` files: simple, but the agent reads them.
