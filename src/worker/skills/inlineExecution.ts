import type { Skill } from '../skills'

export const INLINE_EXECUTION_SKILL: Skill = {
  name: 'inline-execution',
  description:
    'Executes a plan in this same chat, in small batches with a real checkpoint between them: the lean, low-ceremony way to do sequential work that shares context. Open it from executing-plans when the tasks depend on each other.',
  category: 'skills/plan',
  keywords: ['same chat', 'sequential', 'checkpoints', 'batches'],
  content: () => `# Executing a plan inline

Inline execution is the default. You keep the context, the files and the conversation; the work happens task by task, in batches, with the person able to steer between them.

**Announce it once:** "I'll execute the plan inline." Then start; no further ceremony.

## When inline is the right choice

- The tasks build on each other: the next one reads what the last one wrote.
- The plan is short (up to about six tasks) or the files overlap heavily.
- The work needs the conversation's context — names the person chose, a constraint stated three messages ago.
- The person wants to watch and correct as it goes.

Use **subagent-driven-development** instead when tasks are independent, the plan is long, or several can run at once. Mixing the two on the same files is how edits get lost.

## Batch the work

- Put every task into **todo_write** in order. Exactly one \`in_progress\`, and it is the one you are working on now.
- Work a **batch of two or three tasks**, or one task when it is big or risky. A batch is a unit of attention: everything in it touches the same area and is checked together.
- At the end of a batch, run the check the plan names, read the output, and update the todo list before starting the next batch. That update is the checkpoint.
- Between batches, take what arrived: a direction from the person, an approval, a question. A long silent run is the failure mode of this mode.

## Keep it lean

- Read narrowly: the file and the range you need, not the whole project. \`code_outline\` and \`grep\` before \`read_file\`; \`read_many\` when several small files are involved.
- Prefer \`edit_file\` and \`edit_many\` over rewriting a file; a whole-file write risks dropping what you did not read.
- Run the smallest check that can fail: one test file, typecheck, the single command. Run the full suite at the end.
- Do not restate the plan in the chat. The todo list is the plan; the messages are progress and results.

## Handle failures the same way every time

1. Read the actual error, not the summary of it.
2. Fix the cause, not the message: a failing assertion is a fact about the code.
3. Rerun the same check.
4. If it fails twice after real fixes, stop and report: what you changed, the exact output, and the two options you see. Do not start guessing across the codebase.

## Finish

- Run the plan's final check, then compare the result against the plan's goal, line by line.
- Report in one message: what changed (paths), which checks passed with their real output, what was not checked, and anything left over.
- Do not continue into unrequested cleanup. If something else deserves doing, offer it as a next step.

## Traps

- **Batching too much.** Ten tasks in one silent run cannot be reviewed, and a mistake in task two invalidates nine.
- **Skipping the checkpoint.** A batch that ends without a check is a batch you do not know the state of.
- **Keeping a failing step "for later".** Later never comes; the failure compounds.
- **Drifting into a refactor.** The plan is the scope. Note the improvement, finish the plan, then offer it.
`,
}
