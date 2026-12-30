// Skills for working on software with this app's own tools.

import type { Skill } from '../skills'

export const NEW_PROJECT_SKILL: Skill = {
  name: 'new-project',
  description:
    'Sets up a new project that runs from the first minute: the right folder, a small stack that fits, a start command, git, a first check and a SIR.md. Open it when the person wants a new app, site, script or repository from nothing.',
  category: 'skills/code',
  keywords: ['start from scratch', 'scaffold', 'create app', 'set up', 'bootstrap', 'new repository', 'starter'],
  content: () => `# Starting a project

Use it when there is no code yet. If the idea itself is still open (what it should do, for whom), do **brainstorming** first. For one small script, just write it.

## 1. Settle three things

Look before asking: list_files in the chat's folder, run_command for the versions of the tools that are installed.
- **Where.** An empty chat folder is the place. If it holds something else, make a subfolder, and say so. Never scaffold over existing files.
- **What with.** Prefer what is already installed and what the person knows. Take the smallest thing that does the job: one HTML file before a framework, a file before a database. If two choices really differ for them, ask once with ask_questions.
- **Done means what?** One sentence they can check: "I open the page and can add a note."

## 2. Make it run, then make it grow

1. Scaffold with the stack's own generator, with flags for every question it asks: a prompt in run_command waits forever. Read what it made.
2. Remove the demo content you will not use.
3. Write the thinnest slice that runs from end to end.
4. Start it in a terminal (terminal_start), so the person can see and stop it. wait_for_http until it answers. For a page, open it and look: **verify-web-app**.
5. Add one real check: a test, a type check, or a script that fails when the slice breaks. Run it.

## 3. Leave it in order

- .gitignore before the first commit: dependencies, builds, .env, SIR.local.md. Then git init and one commit, if git is there and they want it. Creating a remote or publishing is their decision.
- Secrets: read them from the environment, and put only names in \`.env.example\`. Never ask for a key in the chat.
- README: what it is, how to start, how to test. Five lines are enough.
- SIR.md: the commands you just proved and the decisions that are not obvious. See **write-sir-md**.

## 4. Hand over

Say what runs, the command that starts it, the address, and the next sensible step. Link the entry file. Name what you left out on purpose.

## Traps

- A big template for a small idea: every unused file is something they must understand.
- Installing tools on the whole system. Ask first, or keep it in the project.
- Pinning a version from memory. Let the package manager choose, or look it up.
- "It should work now" without having started it.
`,
}

export const LEARN_CODEBASE_SKILL: Skill = {
  name: 'learn-codebase',
  description:
    'Gets to know an unfamiliar codebase quickly and cheaply, and explains it: entry points, the parts, how one request travels through, where to change something. Open it for "how does this project work", or before changing code you have not seen.',
  category: 'skills/code',
  keywords: ['understand code', 'explain project', 'architecture', 'unfamiliar repository', 'where is', 'onboarding', 'how is it built', 'overview'],
  content: () => `# Learning a codebase

The aim is a map you have checked, not a tour of every file. Skip it when the question is about one function: grep and read that.

## 1. The outside (a few calls)

- SIR.md and AGENTS.md are already in your context. read_many the README and the manifest (package.json, pyproject.toml, go.mod…).
- list_files two levels deep. Note what is generated or vendored, and stay out of it.
- git log with the last 20 or so commits: what is being worked on shows what matters.
- json_query reads the scripts from a big manifest without loading it.

## 2. One thread, end to end

Take one thing the program does for its user, and follow it: the route or button, the handler, the logic, the storage, and back.
- grep for the words on the screen or the address; that finds the start.
- code_outline for a big file, then read_file only the range you need.
- At each step note file:line and what is handed on.

One thread shows the layers, the naming and the way errors are handled. A second one, chosen to be different (a job, an import), shows what is common and what is special.

## 3. The rules nobody wrote down

- Where do tests live, and how is one run? Run one.
- How is something new usually added? Find the last commit that added a similar thing and read its diff.
- What is shared and changed often? That is where changes break things.

For a large codebase with separate parts, start one helper per part with the same questions and a cheaper model, then join their answers. Check a claim or two in the code yourself.

## 4. Tell it

Match the question. For an overview:
1. One paragraph: what it is and what it runs on.
2. The parts, each with its folder and one sentence.
3. The thread you followed, as numbered steps with file links.
4. "To change X, start in Y", for the things they are likely to do.
5. What surprised you, and what you did not look at.

Mark what you read and what you infer. A name is not proof of what a function does.

If they will keep working here, offer to put the proven commands and surprises into SIR.md.
`,
}

export const FIND_ROOT_CAUSE_SKILL: Skill = {
  name: 'find-root-cause',
  description:
    'Debugs methodically: reproduce, narrow down, prove the cause, fix it once, and guard it with a test, instead of trying changes until the error goes away. Open it for a bug, a failing test, a crash, or something that "sometimes" breaks.',
  category: 'skills/code',
  keywords: ['debug', 'bug', 'fix error', 'failing test', 'crash', 'not working', 'broken', 'flaky', 'exception', 'regression'],
  content: () => `# Finding the cause of a bug

Use it whenever the reason is not certain. A typo that the message points at needs none of this.

**The rule: no fix before you can say why it breaks.** A change that makes an error disappear without an explanation usually moves it.

## 1. See it fail

- Read the whole message and the first frame in the project's own code, not the last line only.
- Reproduce it with the smallest command you can: one test, one request, one page. In the browser, web_console and web_snapshot show what the person saw.
- Write down expected and actual, in one line each.
- Cannot reproduce it? Then find what differs: version, data, environment, order, timing. Ask the person for the one fact you cannot get. Do not "fix" it blind.

## 2. Narrow it

Halve the space each time:
- **Where**: check the value at the middle of the path. Right there: the fault is after it. Wrong: before.
- **When**: if it used to work, git log and git diff on the files involved, or git bisect with your small command.
- **What**: remove parts of the input until it stops failing.

Look at real values. Print them or read the state; do not reason about what they ought to be. Remove your prints afterwards.

## 3. Say the cause and prove it

- One sentence: "X happens because Y, so Z." It must explain everything seen, also why it works in the other cases.
- Predict something that has not been checked yet, and check it. If the prediction fails, the cause was wrong: go back, and undo what you changed.
- Change one thing at a time.

After three failed ideas, stop. List what you know for certain, question the assumption they all share, and read the code from the start of the path again. Tell the person where you are.

## 4. Fix and guard

1. Write the check that fails because of this bug, and see it fail.
2. Fix the cause where the wrong value is born, not where it hurts. No catch-all, no longer timeout, no special case for the one input.
3. See the check pass, then run the rest of the tests.
4. grep for the same mistake elsewhere. Fix or name what you find.

Timing faults: wait for the condition, never for a number of milliseconds, and run the check many times.

## 5. Report

The cause, the fix, how you know, and anything still open. If you only have a likely cause, call it that.
`,
}

export const VERIFY_WEB_APP_SKILL: Skill = {
  name: 'verify-web-app',
  description:
    'Tests a web page or app the way a person would, in the browser panel: open it, use it, read the console, look at it at phone and desktop size, and fix what is wrong. Open it after building or changing any page, and before saying that it works.',
  category: 'skills/code',
  keywords: ['test website', 'check page', 'browser', 'ui test', 'does it look right', 'responsive', 'mobile', 'localhost', 'frontend', 'screenshot'],
  content: () => `# Checking a web app in the browser panel

Use it after a change that reaches the screen. For logic without a page, tests are faster. For the person's signed-in accounts, their own Chrome (open_tools ["chrome"]) and only when they asked.

open_tools ["browser", "terminal"] gives you what you need.

## 1. Get it running

- Is it running already? port_check on the usual port, terminal_list for a server the person started. Use that one.
- Else terminal_start and the project's dev command, then wait_for_http until the address answers. Read the terminal if it does not.
- An HTML file needs no server unless it loads modules or data.

## 2. Use it

web_open the address. Tell the person first if they are using the panel.

1. web_console: errors and failed requests before you touch anything.
2. web_snapshot: the controls and their selectors. Is the thing you built there?
3. Do the main task as its user would: web_type, web_click, web_press, then web_wait for the result, not for time. Check with web_text or web_get that the result is right, not only that something changed.
4. Reload. What should be kept is kept?
5. Then try to break it, whichever apply: an empty form, very long text, a double click, wrong input, no data, a failed request, the back button, only the keyboard.
6. web_console again.

## 3. Look at it

web_screenshot, and look at the picture. A page may pass every check and still be broken to the eye.
- The panel can take a phone's width (its viewport menu); ask the person to switch, or open the page in a 390 px wide frame. Check about 390 and 1440 pixels.
- Look for: text cut or overlapping, things out of line, a sideways scroll, contrast too low, a control with no visible focus, a layout that jumps while loading.
- With a dark mode, check both.

For one detail, image_crop with a scale is clearer than another full picture.

## 4. Fix and repeat

Fix the source, let it reload, and do the failed step again, then the main task once more. Do not list faults you can repair yourself.

## 5. Say what you saw

What you did and what happened, with a screenshot where the look matters, and what you did not test. "It compiles" is not "it works". Leave the server running if they will use it and say so; otherwise close the terminal you opened, and only that one.
`,
}

export const REVIEW_CHANGES_SKILL: Skill = {
  name: 'review-changes',
  description:
    'Reviews a set of changes before they are handed over, committed or merged: reads the whole diff against what was asked, hunts for real faults, proves them, and fixes or reports them in order of weight. Open it after finishing work on code, or when the person asks for a review.',
  category: 'skills/code',
  keywords: ['code review', 'check my changes', 'diff', 'before commit', 'pull request', 'merge', 'find bugs', 'quality'],
  content: () => `# Reviewing changes

Use it on your own work before you call it done, and on somebody's when they ask. For a change of a few lines, read the diff once and move on.

## 1. The whole change, and its purpose

- git status and git diff (against the branch it will join, when there is one). New files are not in a plain diff: read them.
- Write the request in one line. Everything in the diff should serve it. What does not is the first finding.
- Read around each change: the callers, the type, the test. grep for each name whose meaning changed.

## 2. Look for faults, in this order

1. **Does it do what was asked**, all of it, also the part that was easy to forget?
2. **Wrong results**: conditions the wrong way round, off by one, null or empty, units and time zones, an error swallowed, a promise nobody waits for, two things at once.
3. **What it breaks elsewhere**: callers with the old meaning, saved data in the old shape, an interface others use.
4. **Safety**: input that reaches a command, a query, a path or HTML; a missing check of who may do it; a secret in the code or the log.
5. **Loss**: deletes, overwrites, migrations. Can it be undone?
6. **Tests**: would they fail if the change were wrong? Break it on purpose, once, if you are not sure.
7. **Leftovers**: prints, commented code, a second helper that does what one already did.

Matters of taste come last, or not at all.

## 3. Prove it

For each suspicion find the input that goes wrong and what happens then, by running it when you can. If you cannot, mark it "not confirmed". Drop the ones that turn out fine; do not report them as caution.

Your own work: read it as if someone else wrote it. For a large or risky change, give a helper the diff and the request, without your reasoning, and ask it for faults only.

## 4. Finish

- **Your own change**: fix it, run the project's checks (tests, types, build), and read the diff of the fixes.
- **Someone else's**: change nothing unless asked. Report heaviest first: file and line, what goes wrong and when, and the fix in a sentence. Say what you checked and what you did not. No findings is a fine result; say it plainly.

Commit, push or merge only when the person asked for it.
`,
}
