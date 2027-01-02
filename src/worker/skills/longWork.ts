import type { Skill } from '../skills'

export const LONG_WORK_SKILL: Skill = {
  name: 'run-long-work',
  description:
    'Runs work that takes longer than one reply: hours of steps, slow builds, many similar items, or several parts at once, so that it survives stops, limits and compaction. Open it before a big migration, a long test run, processing many files, or "do all of this while I am away".',
  category: 'skills/plan',
  keywords: ['long task', 'background', 'many files', 'batch', 'overnight', 'parallel', 'queue', 'while i am away', 'resume', 'migration'],
  content: () => `# Running long work

Use it when the work will not fit in one sitting. A few minutes of steps need only todo_write.

## 1. Settle everything that would stop you

The person will be away, so ask now, in one ask_questions: what may change, what is off limits, what to do when something fails, when it is done. In ask mode each write waits for them, up to 30 minutes, and is then refused: tell them, and let them choose the mode. Auto mode still does not cover deploying, sending, spending or deleting what they did not name.

## 2. Pick the shape

| The work | How |
| --- | --- |
| One slow command | run_command with run_in_background; you are told when it ends |
| Something outside has to happen first | wait_for, then end the reply; you are woken when it does |
| Steps that build on each other | This chat, one by one, with a progress file |
| Stages too big for one reply | The queue (open_tools ["chats/queue"]): one self-contained prompt for each stage |
| Independent parts | Helpers, each with its own files. See **subagent-driven-development** |
| The same thing for many items | A script. Do three by hand first to learn the exceptions |

Never let two workers write to the same file. Do not poll or sleep for something that will report by itself; do other work or end the reply.

## 3. Keep the state outside your head

A long conversation is replaced by a summary, also in the middle of a reply, and a reply can stop at any time. So keep a file in the folder, e.g. \`.sircode/progress/<topic>.md\`:
- the goal and the rules agreed, in a few lines
- the steps, with done, doing, failed and why
- the exact command for the next step

Update it after every finished step, not at the end. On "continue", read it first and check the last step before you repeat anything.

Make each step safe to run twice, and small enough to lose. In a git repository, commit after each finished step if the person agreed to commits.

## 4. While it runs

- Try the whole path on one item before you do all of them.
- Check as you go: a count, a test, a sample opened and read. A thousand wrong files are worse than a stop.
- One item fails: note it and go on. The same failure three times, or anything that loses data: stop and say so.
- Watch the cost. Long output goes to a file, and you read its end.

## 5. Report

What was done, with numbers; what failed and why; what was skipped; where the results are; how to undo it. notify when it ends, if they are waiting. Remove your temporary files, stop the tasks you started, and leave the rest alone.
`,
}
