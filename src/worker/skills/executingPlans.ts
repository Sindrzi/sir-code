import type { Skill } from '../skills'

export const EXECUTING_PLANS_SKILL: Skill = {
  name: 'executing-plans',
  description:
    'Carries out a written plan: load it, review it critically, choose inline or subagent execution, then work task by task with the plan\'s own checks and a report at the end. Open it when a plan already exists and the work now has to be done.',
  category: 'skills/plan',
  keywords: ['carry out plan', 'implement plan', 'follow plan', 'work through'],
  content: () => `# Executing a plan

A plan is a promise about how the work will be done. Executing it means keeping that promise, or saying plainly why it can no longer be kept. This skill is the discipline around that.

**Announce it once:** "I'm using the executing-plans skill to implement this plan." Then work.

## 1. Load the plan and look at the ground

- Find the plan: the path the person gave, else \`docs/plans/\`, else ask. Read all of it before starting; the last task often explains the first.
- Look at the working folder as it is now: \`git status\`, the files the plan names, the scripts it runs. A plan written yesterday may describe a file that has since changed.
- If the chat has no folder and the work is outside one, say where you will work before the first edit.

## 2. Review it critically before touching anything

Read the plan as the reviewer, not the executor:

- **Do the paths exist?** Check each file the plan creates, modifies or tests.
- **Are the interfaces real?** A task that "uses uploadFile(file, { retries })" needs a task that defines it.
- **Is the order safe?** Every task should leave the project working; a rename after its uses is a broken plan.
- **Are the checks runnable?** The command exists, the script is in package.json, the test file is where it says.
- **Is anything missing?** A requirement with no task is a gap, not a detail.

If something is wrong or unclear, raise it with the person before the first edit — with ask_questions when it is a choice, in plain chat when it needs explaining. Then fix the plan and continue. Do not silently improve a plan while executing it.

## 3. Choose how to execute

- **Inline** — the default: the tasks are sequential, share context, or are few. Open **inline-execution**.
- **Subagent-driven** — the tasks are independent, the plan is long, or several can run at once. Open **subagent-driven-development**.
- Say which one you are using and why, in one line. Do not mix them by accident: a helper that edits what you are editing is a merge conflict with a person's face on it.

## 4. Work the plan

- Put the tasks into **todo_write** in the plan's order. Keep exactly one \`in_progress\` and mark a task done only when its check has passed.
- Follow each step as written: the same files, the same commands, the same order. The plan's steps are small on purpose; skipping the "run it and watch it fail" step is how a test that never tested anything gets merged.
- Run every verification the task names, and read the output instead of assuming it. If the output is not what the plan expected, stop at that step.
- Approvals are part of the work: in Ask mode a write or a command waits for the person. Say what you are about to run; never retry a refusal through another tool.
- When reality disagrees with the plan (a file moved, an API changed, a test fails for an unrelated reason), stop and decide out loud: fix the plan first, then the code. A plan edited silently is a plan nobody can review.

## 5. Stop instead of forcing

Stop and ask when:

- a step is blocked by something the plan did not foresee (missing dependency, no credentials, an unclear instruction);
- the same check fails twice after real fixes;
- a task turns out to need a decision the person has not made;
- the plan asks for something destructive or irreversible that the person has not approved.

Say what you tried, what the output was, and what you need. Guessing here is more expensive than a question.

## 6. Report

When the last task passes:

- Run the plan's final check — the full suite, the build, the page — not only the last task's test.
- Compare the result with the plan's goal sentence. Say what is done, what changed outside the plan (if anything), what is left, and what you could not verify.
- Keep it to the facts the output shows: commands, results, paths. No victory lap, and no claiming a thing works that you did not see work.

## Remember

- Review first, execute second.
- One task at a time, one in progress.
- The plan's checks are the definition of done, not your confidence.
- Fix the plan before you fix its deviations.
- Nothing unrequested: no extra refactors, files, dependencies or polish.
`,
}
