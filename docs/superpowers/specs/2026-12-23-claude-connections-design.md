# Connecting Claude, OpenAI and OpenCode

Status: approved by the owner on 23 December 2026.

## Why

The owner wants to use the AI accounts they already pay for, in one app: OpenCode, OpenAI and Claude, each by API key and by sign-in. With Claude, Claude Code should do the work, and Sir Code should show it and answer it, also when it runs on Anthropic's machine.

## Goals

- Claude by API key, as a full model for Sir Code's own agent.
- Claude Code on the person's computer, driven from a Sir Code chat.
- Claude Code cloud sessions, started, shown and answered from a Sir Code chat.
- OpenCode pay-as-you-go by API key, as a choice of its own beside Go.
- ChatGPT answers appear while they are written.

## Not goals

- No sign-in with Claude inside Sir Code, no reading, storing or passing on of Claude's tokens. Anthropic does not allow it.
- Claude Code is not bundled or installed by Sir Code.
- No reading of Claude's website, and no use of undocumented addresses.
- Sir Code's own agent is not replaced; Claude Code is one more way to work.

## Approaches

How Claude Code gets in: (1) the person installs and signs in to Claude Code themselves, Sir Code starts it; (2) Sir Code ships it, which makes the installer larger and brings Anthropic's commercial terms; (3) API key only. **The owner picked 1**, together with the cloud sessions.

How cloud sessions are read: Anthropic documents no way for other apps to read them live. Hooks are documented: Claude Code can send each event to an address. **Tested on 23 December 2026** with one session: text, tool calls with input and result, and permission questions arrived within about a second, and a yes from outside ran the command. Reading the website instead was ruled out.

## What the person sees

**Settings → AI providers**

| Entry | Ways in |
|---|---|
| OpenCode | sign-in (Go and pay-as-you-go), key for Go, key for pay-as-you-go |
| OpenAI | API key, sign in with ChatGPT |
| Claude | API key; "Claude Agent" on this computer |

"Claude Agent" shows: not installed (with a link to the official guide), not signed in (with the command to run and a button that opens it in Sir Code's terminal), or ready with the version. "Check again" looks once more. The name is "Claude Agent" because Anthropic does not allow "Claude Code" as a menu name; plain text may say that it runs Claude Code.

**Model picker.** A group "Claude Agent" with "On this computer" and "In Claude's cloud", and the models Claude Code offers. The choice is made when a chat starts and stays for that chat: the two agents keep different histories. "Continue with Sir Code" makes a new chat with the text of the old one.

**In the chat.** Text, thinking, tool cards, file changes, lists of steps, pictures, helpers, questions and plans look like they do today. A small "Claude Agent" sign stands at the reply. Stop, queue and a direction during a reply work.

## Part 1: Claude by API key

- An adapter of its own for Anthropic's Messages API with the official SDK, beside the two that exist. Streaming text and thinking, tools, pictures, thinking effort, prompt caching, usage and cost.
- Anthropic checks that a conversation is only added to. Thinking blocks are kept as they came and sent back unchanged, and a chat's earlier part is not rewritten between calls. Where Sir Code shortens a chat, it starts anew from the summary.
- A refusal by Claude's safety check is shown in plain words. Another model is not used by itself.
- The model list comes from Anthropic, not from a fixed list.
- It works wherever Sir Code's agent works: computer, phone, later the cloud.

## Part 2: Claude Agent on this computer

- The desktop service starts the person's own `claude` through Anthropic's Agent SDK, in the chat's folder, one process per running reply. The session id is kept with the chat, and the next message resumes it.
- Signed in or not is asked with `claude auth status`. Sir Code never opens Claude's credential files. `ANTHROPIC_API_KEY` and similar variables are taken out of the process, so that the plan is used and not a key by accident.
- The person's own Claude Code setup applies (its settings, instructions, skills, hooks and MCP servers): it is their Claude, and it should behave as in the terminal. Sir Code still looks at every call before it runs, so a call their Claude settings already allow does not get past a block rule or, in Ask, past the question. (My call.)
- Modes: Ask, Auto and Plan are passed on. Every permission question comes as Sir Code's card, and the person's own block rules apply before it. Auto means the same as in Sir Code.
- Claude's own tools do the work. Sir Code adds those Claude lacks: the chat's browser and previews, memory, artifacts, own tools, messages to other chats, scheduled tasks. They go through the same checks as today. Secrets stay with Sir Code and are not given to Claude.
- Works from the first version: chat, attachments, `@` mentions, voice, messages from other chats, export. Sir Code's skills, own commands and project instructions are given along. Scheduled tasks and other replies nobody asked for at that moment do not use a Claude plan at first: that is the part of the terms that is least clear. (My call.)
- `/undo` covers its changes through Sir Code's own record of files before and after each command and edit.
- Commands of Claude Code (such as `/compact`) are listed in the composer with their source. `/goal` and waiting use Sir Code's.
- A usage limit of the plan is shown with the time it renews. No money amount is shown for a plan.
- Phone: through the paired computer, as every chat that works there.

## Part 3: Claude Agent in Claude's cloud

- Start: `claude --cloud "task"` in the repository. A following message: `claude -p "message" --cloud <id>`. Both are documented and use the person's own sign-in.
- Reading: hooks in the repository's `.claude/settings.json` send events to the Sir Code service, which passes them to the chat. So this part needs that service.
- The hooks file holds no key. Each session proves itself with a key from the environment's own settings in Claude; the address alone gives nothing. Events are kept only until the app has them, at most 7 days.
- Set-up, once for each repository, with a guide that checks every step: add the hooks file (the person sees the change and commits it), add the address and the key to the Claude environment.
- Modes in the cloud: Ask shows each question in Sir Code; Auto and block rules are answered by the Sir Code service, also with the app closed; Plan starts Claude's own plan mode. (My call.)
- Only sessions started from Sir Code are shown. Events of others in the same repository are thrown away unread, so that nothing lands in Sir Code by surprise. (My call; showing all of them is possible.)
- A computer signs in to the Sir Code service with the same account as the phone; that sign-in is built with the service, not here. Starting and sending needs the computer, because Claude Code runs there. The phone can read and answer with the computer off, but not send a new message. (My call.)
- Permission questions wait up to 10 minutes for an answer in Sir Code. They can always be answered on Claude's page too, and the card then closes.
- Text comes message by message, not letter by letter.
- When something is missing (no hooks, service not reachable, a session with several repositories), the chat still starts and sends, and shows "Open in Claude" with the address.
- "Continue on this computer" takes the session over with `claude --teleport`. It is a copy: later work does not go back.

**To test before building part 3**, since the first test could not: start and follow-up by `claude --cloud` on the owner's computer, a no from outside, questions with answers, helpers, an environment with limited network, a wait of 10 minutes, and whether a key can reach the hooks without standing in the repository. If the last one fails, the part comes back to the owner with what is possible.

## Part 4: small ones

- OpenCode pay-as-you-go as a preset of its own for an API key.
- ChatGPT sign-in: answers stream.

## Constraints

- Windows, macOS, Linux; the phone as said above. App copy in English.
- Claude Agent chats send the person's text and files to Anthropic, under the person's own account; Settings says so.
- Before other people get "Claude Agent", the owner asks Anthropic in writing whether an app like this may drive the person's own Claude Code on a Claude plan. Until then the entry is behind a switch that is off in public builds. Part 1 does not depend on it.
- Anthropic can change limits, prices and hooks. Every part fails with a true sentence and leaves the rest of the app working.

## Order

1. Part 4 and part 1. 2. Part 2. 3. The open tests, then part 3, after the shared service works.

Parts 4, 1 and 2 get their plans after this approval; part 3 gets its own after its tests.

It starts after the fixes and features the owner asked for earlier.

## Left to the builder

File layout, table layout, how processes are kept alive between messages, the wording of cards, and how Claude's tool names map to today's cards.
