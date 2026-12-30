import type { Skill } from '../skills'

export const WRITING_PLANS_SKILL: Skill = {
  name: 'writing-plans',
  description:
    'Turns an agreed design or a stated requirement into an implementation plan someone else could follow: exact files, ordered tasks, real code and real commands, each step verifiable. Open it before starting multi-step work, and keep the plan in the working folder.',
  category: 'skills/plan',
  keywords: ['plan', 'steps', 'tasks', 'specification', 'roadmap', 'break down'],
  content: () => `# Writing a plan

A plan is for the person who executes it — often you, on a later turn, with none of this conversation in front of you. Write it so that someone with the toolset but none of your context can follow it without guessing.

**Announce it once:** "I'm writing the implementation plan." Then write it; do not narrate each step.

**Save it** in the working folder: \`docs/plans/YYYY-MM-DD-<topic>.md\`, unless the person wants it elsewhere.

## 1. Check the scope first

- One plan covers one piece of work that ends in something that runs or reads as finished. If the design covers several independent pieces, write one plan per piece and say in which order they go.
- If there is no design and the request is large or vague, open **brainstorming** first. A plan built on guesses multiplies them.

## 2. Map the files before the tasks

- List every file the work creates, changes or reads, and say in one line what each one is responsible for.
- One responsibility per file. Files that change together live together.
- Follow the patterns already in the project; do not introduce a framework, a folder shape or a naming scheme of your own.
- If a file you must touch has grown unwieldy, a split can be part of the plan — but only when it serves this work.

## 3. Right-size the tasks

- A task is the smallest unit that ends with something checkable and could be reviewed on its own.
- Setup, configuration and documentation belong to the task whose result needs them; do not make them a task of their own.
- Order the tasks so each one leaves the project working: a rename before the code that uses the new name, the schema before the query, the tests beside the change.

## 4. Write each task the same way

\`\`\`markdown
### Task 2: Retry the upload once

**Files:**
- Modify: \`src/uploads.ts:40-72\` (the upload loop)
- Test: \`tests/uploads.test.ts\` (new)

**Interfaces:**
- Uses: \`postChunk(chunk, signal)\` from Task 1
- Produces: \`uploadFile(file, { retries })\`

- [ ] Step 1: write the failing test
      (the actual test code, not a description of it)
- [ ] Step 2: run it and watch it fail
      \`bun test tests/uploads.test.ts\`
- [ ] Step 3: make the smallest change that passes
      (the actual code)
- [ ] Step 4: run the test again, then the surrounding suite
- [ ] Step 5: commit
\`\`\`

- Steps are actions of two to five minutes, not phases.
- Every code step carries real code, and every command step the exact command with the expected result.
- Name the interfaces: what a task uses from the one before it and what it hands to the one after. That is how tasks stay consistent when they are read out of order.

## 5. No placeholders

These are plan failures, not shortcuts:

- "TBD", "TODO", "implement later", "add the details".
- "Add error handling", "add validation", "handle edge cases" without showing what that means.
- "Write tests for the above" without the tests.
- "Similar to Task 3" — repeat the code; the reader may see the tasks in another order.
- A reference to a function, type or file that no task defines.

## 6. Read it once with fresh eyes

- **Coverage**: every requirement in the design maps to a task. List the gaps and add the tasks.
- **Placeholders**: scan for the patterns above and fix them.
- **Consistency**: the names, signatures and paths in later tasks match the earlier ones. A \`clearLayers()\` that becomes \`clearFullLayers()\` in Task 6 is a bug in the plan.
- **Risk**: name the one step most likely to go wrong, and what to do if it does.

## 7. Hand it to execution

- A plan is executed with the **executing-plans** skill: it loads the plan, reviews it against the folder and picks a mode.
- Sequential work that shares context goes inline (**inline-execution**): batches of tasks with a real check between them.
- Long plans with independent tasks go task by task through helpers (**subagent-driven-development**), one fresh subagent per task and a review before the next.
- Either way the tasks live in **todo_write**, one in progress, and a task is done when its check passes — not when the code is written.
`,
}
