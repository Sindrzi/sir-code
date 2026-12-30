import type { Skill } from '../skills'

export const SUBAGENT_DRIVEN_SKILL: Skill = {
  name: 'subagent-driven-development',
  description:
    'Executes a plan by giving each task to a fresh subagent and reviewing the result before the next one: fresh context per task, a review gate between tasks, and no two helpers editing the same file. Open it from executing-plans for long plans with independent tasks.',
  category: 'skills/plan',
  keywords: ['helpers', 'subagents', 'parallel tasks', 'review each task', 'delegate'],
  content: () => `# Subagent-driven development

Each task gets a helper with a clean context, and you review what comes back before the next task starts. The point is not speed: it is that a fresh context cannot drift, and a review between tasks catches a wrong turn while it is still one task wide.

**Announce it once:** "I'll execute the plan task by task with a subagent for each." Then work.

## Before the first dispatch

- The plan must exist and have been reviewed (see **executing-plans**). A task text that is vague becomes a helper that guesses.
- Know the file map: which task touches which files. Two helpers on one file at the same time will fight; sequence those tasks instead of parallelising them.
- Know each task's check: the exact command that says the task is done. If the plan does not name one, write it now and tell the person.
- Put the tasks into **todo_write**; one \`in_progress\` at a time.

## Dispatch one task

Give the helper everything it needs, because **it cannot ask the person anything** and it does not see this conversation:

- The task text from the plan, verbatim, plus the goal in one sentence.
- The exact files to create or change, with line ranges when the plan has them.
- The interfaces: what it may call from earlier tasks, and what it must expose for later ones.
- The check to run and what a pass looks like.
- What to report: the files it changed, the command output, anything it could not do.

Use \`spawn_subagent\` with a short \`title\`. Pick the \`model\` when the choice matters: a cheaper, faster model for mechanical work (renames, moving code, adding a test that follows an existing pattern), the same model as yours for anything that needs judgement. Leave \`effort\` alone unless the task is unusually deep.

Dispatch a second helper only when its task is truly independent: different files, no shared interface. Independent tasks can run at the same time; dependent ones wait for review.

## Collect and review

- If your next step depends on the result, \`wait_subagent\` for it. If not, keep reviewing or preparing and collect it with \`list_subagents\` afterwards.
- A helper that runs long is not a helper that is stuck: check its activity in the Subagents panel before stopping it.

Review in two passes, in this order:

1. **Spec compliance** — does it do exactly this task, no more and no less? Read the diff of the files it names, run the task's check yourself, and compare with the plan. An unrequested refactor is a failure even when the code is nice.
2. **Quality** — does it follow the project's patterns and names, handle the states the plan asked for (empty, loading, error), keep types honest, and leave the tree working? Look for placeholders, swallowed errors, and tests that assert nothing.

Write the verdict as a short list: passed, or the exact things to change with file and line.

## Reject and iterate

- Small, precise fixes: send them back with \`send_subagent_message\` (mode \`queue\` waits for its current run) and review again. The same helper keeps its context, which is cheaper than a new one.
- A wrong approach: \`stop_subagent\`, then either resume it with a corrected task or start a fresh helper with a narrower one.
- Fixing it yourself is fine when the delta is one or two lines; do not turn review into a rewrite, or the helper's context and yours drift apart.

## Between tasks

- Mark the task \`done\` in **todo_write** only after its check passed under your hands.
- Before starting a dependent task, make sure the interface the plan promised actually exists in the code; adjust the next task's text if reality differs, and say so to the person.
- Report after each task or two: what the helper changed, what passed, what is next. One or two lines.

## Finish

- Run the plan's final check yourself — full suite, build, the page — not a summary of a helper's run.
- If two or more helpers worked in parallel, review the combined diff once: duplicated helpers, missing wiring, two versions of the same constant.
- Report per task: done or not, the check that proves it, files touched, and anything left. Say what you did not verify.

## Limits and manners

- The chat has a cap on helpers working at once (Settings, "Working at once"). When it is reached, wait for one or do small tasks yourself.
- Helpers work in the same folder as the chat, so they inherit its permission rules; outside auto mode a path outside the folder is refused for them and they cannot ask, so tell them to stay inside.
- A helper's dangerous tools ask the person in the chat's Subagents panel when the chat is in Ask mode. Warn the person before a batch of helpers that will each need approvals, or switch the batch to inline execution.
- Never let helpers launch chats or spawn more helpers just to parallelise further; that is what this skill is for, and it stays at one level.
`,
}
