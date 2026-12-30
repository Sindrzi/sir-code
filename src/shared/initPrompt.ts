/** What /init sends: the agent studies the project and writes its SIR.md. */
export function initPrompt(focus = ''): string {
  return `Study this project and write a SIR.md in the working folder: the instructions every later chat here starts with. If the chat has no working folder, ask me which project you should use and stop.

First look around: the README, manifests and build files, CI, the folder structure, a few central source files, and any existing SIR.md, AGENTS.md, CLAUDE.md, .cursorrules or Copilot instructions.

Then write what someone new to this code could not guess and would get wrong:
- the commands to install, run, build, lint and test, including how to run a single test
- the architecture in broad strokes: the parts, how they talk to each other, where things live
- conventions and gotchas that differ from the usual

Rules:
- If SIR.md already exists, improve it with small edits and keep what is still true. Do not start over.
- If AGENTS.md exists, it is loaded too: do not repeat it. Point to other useful documents with @path imports instead of copying them, but only the ones every chat needs.
- Keep it short, under 200 lines. No generic advice, no file listings anyone can see, nothing you did not check in the code.
- Never put keys, passwords or other secrets in it.
- Start the file with "# SIR.md".

At the end tell me in a few lines what you wrote and what you were unsure about.${focus.trim() ? `\n\nPay special attention to: ${focus.trim()}` : ''}`
}
