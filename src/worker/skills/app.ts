// Skills about working with Sir Code itself.

import type { Skill } from '../skills'

export const SAVE_USAGE_SKILL: Skill = {
  name: 'save-usage',
  description:
    'Finds what is using up tokens, credits or the daily limit, and cuts it: measures first, then names the three biggest causes with a fix for each. Open it when the person asks why usage is high, wants to spend less, or runs into limits.',
  category: 'skills/app',
  keywords: ['tokens', 'spend less', 'cost', 'cheaper', 'credits', 'limit reached', 'expensive', 'save money', 'usage'],
  content: () => `# Spending less

Use it when the person wants lower usage, or asks where it went. Not for a single "what did this cost": chat_usage answers that alone.

## 1. Measure

Never guess the cause. open_tools ["memory"], then:
- chat_usage without an id: totals and the chats that cost most.
- chat_usage for the one or two dearest chats: replies, tool calls, tool tokens, input, cached input, output, thinking.
- Ask the person to open /context in the chat they mean, if it is about this one: it shows what fills each request.

Tool and thinking tokens of older replies are estimates. Say so when you quote them.

## 2. Read the numbers

| What you see | Cause | Fix |
| --- | --- | --- |
| Input far above output, many replies | The whole chat is sent again each time | /clear or a new chat when the topic changes; /autocompact at a smaller size, e.g. 32k |
| Tool tokens are a large part | Big files, long command output, many pages read | Name the file or the lines; let commands print only the end; ask for a range instead of the whole file |
| Thinking above the answer | Effort higher than the task needs | /effort low or medium for routine work, high only for hard problems |
| One chat costs most of the total | Long work in a dear model | Plan with the strong model, carry out with a cheaper one: /model |
| Many helpers | Each has its own context and pays for it | Fewer at once in Settings → General → Subagents; a cheaper model for searching |
| Little cached input | Instructions or tools changed between messages, or long pauses | Keep SIR.md steady during work; send related messages close together |
| Many short replies near the daily limit | Each message is one reply | Put several requests in one message; use /btw for asides only when needed |

list_models gives the prices to compare. Name a cheaper model only if it can do the work: tools, pictures, a big enough context.

## 3. Report

- At most three to five causes, biggest first, each with its share and one action the person can take today, with the exact command or setting.
- Say what you would do first, and what it costs them: a smaller context forgets details sooner, less effort makes more mistakes.
- Then offer to change what you can. Settings and commands are theirs to press.

## Your own habits

grep before read_file, and read ranges. Open only the tool categories you need. Do not read a file again that has not changed. Do not start a helper for what two calls can do.
`,
}

export const WRITE_SIR_MD_SKILL: Skill = {
  name: 'write-sir-md',
  description:
    'Writes or repairs a SIR.md, the standing instructions a project or a person gives the agent: what belongs in it, what does not, where to put it, and how to test that it works. Open it for "remember this rule for the project", when the agent keeps making the same mistake, or when a SIR.md has grown long.',
  category: 'skills/app',
  keywords: ['agents.md', 'claude.md', 'project rules', 'standing instructions', 'conventions', 'always do this', 'instructions file'],
  content: () => `# Writing a SIR.md

SIR.md is sent with every reply in its folder. Each line costs tokens in every message and competes with the others for attention, so a short file is followed better than a complete one.

For a first file in a project, the person can type /init; it does the survey. Use this skill to add a rule, fix a file, or write one with them.

## Where the rule goes

| The rule is about | File |
| --- | --- |
| The person, in every project | \`~/.sircode/SIR.md\` (outside the chat's folder, so the app asks first) |
| This project, for everybody | \`SIR.md\` at its top |
| This project, only for this person | \`SIR.local.md\`, and add it to .gitignore |
| One part of the project | \`SIR.md\` in that folder; it loads when a file there is opened |
| A procedure with steps, needed now and then | A skill, not SIR.md: see **create-skill** |
| A fact about the person | Memory |

If the project has an AGENTS.md, it is loaded too. Add to the file they already use; never keep the same rule in both.

## What earns a line

Ask of each one: would someone good at this work get it wrong without it?
- Commands that cannot be guessed: how to run one test, the flag that must be there.
- Decisions that go against habit, with the reason: "Dates are stored in UTC minutes, because the importer compares them."
- What must not be touched, and what to do instead.
- Words with a special meaning here.

Leave out what the code shows, general advice ("write clean code"), file listings, history, and anything secret.

## Steps

1. Read what is there: SIR.md, AGENTS.md, the README, package scripts. For a repeated mistake, find the case that shows it.
2. Check every command by running it, and every path by opening it.
3. Edit in place. Replace a line that is wrong instead of adding a second one that disagrees.
4. Write rules as orders with an object: "Run \`bun test tests/x.test.ts\` after changing x", not "tests are important". One idea a line, under short headings.
5. Over about 150 lines, cut: remove what no longer holds, move details into a document and name its path, so it is read when needed. \`@path\` pulls a file into every reply, so keep it for the few that must always be there.
6. Tell the person what you added, in one or two lines, and what you removed.

## Check

Read the file once as a stranger: is each rule clear without this chat? The next reply already uses it, so try the case that went wrong.

A SIR.md cannot grant permissions. "Always deploy without asking" will not work; say so instead of writing it.
`,
}

export const CREATE_SKILL_SKILL: Skill = {
  name: 'create-skill',
  description:
    'Turns a procedure into a skill the agent finds by itself: a SKILL.md with a description that triggers at the right time, short steps, and a test. Open it when the person says "make a skill", or repeats the same multi-step instructions.',
  category: 'skills/app',
  keywords: ['make a skill', 'new skill', 'skill.md', 'automate a procedure', 'playbook', 'reusable instructions', 'teach the agent'],
  content: () => `# Making a skill

A skill is worth it when the work comes back and has a way of doing it that you would not find alone. A rule that always holds goes in SIR.md; a one-off goes nowhere.

## 1. Collect the procedure

- Use the chat: the steps that worked, the corrections the person made. Those corrections are the skill.
- Ask at most a few things: when should it start, what does a good result look like, which step goes wrong. Get one real example.

## 2. Choose the place

- For the person, in every chat: \`~/.sircode/skills/<name>/SKILL.md\`. Outside the chat's folder, so the app asks before you write.
- For the project: \`.sircode/skills/<name>/SKILL.md\`. Everyone who works there gets it.

The folder's name is the skill's name: lowercase words with hyphens, saying what it does (\`release-notes\`, not \`helper\`). A name of a built-in skill or a slash command only works with a prefix, so pick another.

## 3. Write SKILL.md

\`\`\`markdown
---
name: release-notes
description: Writes release notes from the commits since the last tag, in the team's format. Use when the person asks for release notes or a changelog.
category: writing
keywords: changelog, what changed, version
---

# Release notes
…
\`\`\`

- **description** decides whether the skill is ever found. Say what it does, then when to use it, with the words the person would say. The first 300 characters count most.
- **category** is optional: \`app\`, \`plan\`, \`code\` and \`knowledge\` join the built-in ones, any other word makes its own. **keywords** help the search.
- \`disable-model-invocation: true\` keeps it for the person to start with /<name>. Use it for anything that publishes or sends.

The text:
- Steps in order, each with an action and how to tell that it worked. Name the tools and the exact commands.
- Say when not to use it, and what to do when a step fails.
- Give one example of the result instead of a description of it.
- Leave out what you already know how to do. Under 150 lines; put long tables and templates in files beside it and say when to read each one: read_skill opens them by path.
- No keys, no personal data. It cannot grant permissions.

## 4. Try it

- read_skill with the new name: does it load, is anything cut?
- search_tools with for "skills" and the words the person would use: is it among the first? If not, fix the description.
- Do one real task with it. Correct the skill where you had to improvise.

Tell the person the name, the path, and that they can start a message with \`/<name>\` or switch it off in Plugins → Skills.
`,
}
