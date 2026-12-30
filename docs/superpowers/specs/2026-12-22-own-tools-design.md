# Own tools

**Why.** Some apps have an API but no MCP server, and some jobs need a small program. The person makes a tool for them, by hand
or by asking the agent, and every chat can then use it like a built-in one. Keys go in through the secrets form, never through the chat.

**Starts after** project secrets and project pages are merged: it uses `request_secret`, scopes and the mask from there.

## Two kinds

- **API**: a connection with a name, base address, one secret and a list of actions. An action has a name, a description for the
  agent, method, path, parameters (name, type, description, required, where: path, query, header or body) and whether it only reads. No code.
- **Program**: a script (JavaScript or Python) with a name, description and parameters. It gets its input as JSON on stdin, named secrets as variables, and answers on stdout. With a time limit and an output limit.

One folder per tool with `tool.json` and the script: yours in `~/.sircode/tools/<name>/`, a project's in `<folder>/.sircode/tools/<name>/`.
The file names its secrets and never holds a value.

## Using them

- Each is a catalog category found by tool search and opened when needed, like an MCP server; actions are named `own__<tool>__<action>`.
- Every call asks in Ask mode, always-allow rules work as for MCP tools. Plan mode takes only reading actions of a tool the person marked as trusted.
- An API tool sends its secret only to its own base address, over https, and loses it on a redirect elsewhere. A program that takes a secret follows the
  same rule as a command: it asks, also in Auto, unless the secret has "use without asking".
- Results pass the secrets mask.

## Making them

- **By hand:** Plugins → Own tools → New: API or Program, a form with parameters, a code field for a program, the secret (choose one or add a new one in the same place), and Test, which shows the real answer.
- **By the agent:** `create_own_tool`, `update_own_tool`, `test_own_tool`, `delete_own_tool`, `list_own_tools`. Creating, changing and deleting always ask, also in Auto, and the card shows the address and
  secret or the whole script. If a key is missing the agent opens the secrets form. A built-in skill says how to make a good tool from an API's documentation.
- A changed address, script or secret name counts as a new tool: it asks again before it may use the secret.
- A project's tools may have been written by anybody, so none runs before the person allows that exact version, as with a project's MCP servers.
- Scheduled runs may use tools but not make or change them. A phone may use and see them; making, changing and allowing stays on the computer.

## Left out for now

Signing in through a browser (OAuth), importing a whole OpenAPI file by button (the agent can read one), sharing tools between people, a separate sandbox: a program runs with the person's own rights, and the page says so.
