import type { Skill } from '../skills'

export const BRAINSTORMING_SKILL: Skill = {
  name: 'brainstorming',
  description:
    'Turns a rough idea into an agreed design before anything is built: explore the context, ask one question at a time, offer two or three approaches, present the design in sections for approval, then write it down. Open it for any new feature, page or document whose shape is not settled yet.',
  category: 'skills/plan',
  keywords: ['idea', 'design', 'approaches', 'options', 'requirements', 'new feature', 'shape'],
  content: () => `# Brainstorming an idea into a design

Use this when the person brings an idea that is not yet a specification: a new feature, a page, a tool, a document, a change of behaviour. The goal is a design the person has agreed to before any file is touched.

**Hard gate:** do not write code, scaffold a project, create files or start the implementation until you have presented the design and the person has approved it. This holds for every request, however simple it looks. For something tiny the design can be three sentences — but it is still shown and still approved.

## 1. Look before you ask

- Read the working folder: README, AGENTS.md or CLAUDE.md, package scripts, the files the change touches, recent git log. Use list_files, find_files, read_file, grep, git.
- Check what Sir Code already remembers: the conversation, memory facts, and the project's instructions when the chat is in a project.
- Write down what you already know and what you are guessing. Only the guesses become questions.

## 2. Ask one question at a time

- Purpose first: what is this for, who uses it, what does success look like?
- Then constraints: what must not change, what must it work with, what is out of scope, what is the deadline or budget.
- One question per message. If a topic needs three questions, that is three messages.
- When the answer is a choice, use **ask_questions** with two to four real options, each with a one-line description. When it is open, ask in plain chat.
- If the request describes several independent pieces (a shop with billing, accounts and inventory), say so early and agree on the pieces and their order before refining any of them.
- Stop asking when the remaining unknowns no longer change the design.

## 3. Offer two or three approaches

- Each one in a couple of sentences: how it works, what it costs, what it gives up.
- Lead with the one you recommend and say why.
- Cut ruthlessly: remove every feature nobody asked for, every abstraction with one user.
- Say plainly when the approaches are close; do not invent a trade-off to look thorough.

## 4. Present the design in sections

- Scale each section to its complexity: a few sentences when it is simple, a short paragraph when it is not.
- Cover what matters for this work: the shape of the result, the pieces and what each one owns, the flow of data or content, the states (empty, loading, error), what is not being built.
- Ask after each section whether it looks right, and be ready to revise. Approval of one section is not approval of the whole design.
- Prefer small units with clear boundaries: each one does one thing, has an obvious interface, and can be checked alone.

## 5. Write it down

- Save the agreed design as Markdown in the working folder, unless the person wants it elsewhere: \`docs/designs/YYYY-MM-DD-<topic>.md\`. Create the folder if it does not exist.
- Include: the goal, the users and the problem, the chosen approach and the rejected ones with why, the pieces and their boundaries, the flows and states, what is out of scope, and the open questions with their answers.
- Read it back once and fix placeholders, contradictions and anything that could be read two ways. Then show the path and ask the person to read it before planning.
- Keep the plan out of the design document: the design says what and why, not the order of edits.

## 6. Hand over to a plan

When the design is approved, open the **writing-plans** skill and turn it into a plan. Do not jump straight from "sounds good" to editing files, and do not open any other skill at this point.

## Traps

- **"This is too simple to need a design."** The simple ones hide the assumptions that waste the most work. A short design is still a design.
- **Designing by monologue.** A long message full of guessed requirements is not brainstorming; the questions are the point.
- **Asking what you could find out.** Reading the folder is not a question for the person.
- **Skipping approval.** "I will start with X" is not approval. Wait for a clear yes.
`,
}
