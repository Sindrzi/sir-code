// POST /api/questions/:id: the person's answers to the questions the model
// asked. The waiting reply polls the row this writes, then continues with them.

import { Hono } from 'hono'

import { now } from '../db'
import type { AppContext } from '../env'
import { parseAnswers } from '../questions'

export const questions = new Hono<AppContext>()

questions.post('/:id', async (c) => {
  const owner = c.get('user').sub
  const requestId = c.req.param('id')
  if (!requestId || requestId.length > 200) return c.json({ error: 'questions', message: 'Unknown question.' }, 400)
  const body = await c.req.json<{ answers?: unknown }>().catch(() => ({}) as { answers?: unknown })
  const answers = parseAnswers(body.answers)
  if (!answers) return c.json({ error: 'answers', message: 'Answer or skip at least one question.' }, 400)

  await c
    .get('db')
    .prepare(
      `INSERT INTO question_answers (id, owner_sub, answers, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET answers = excluded.answers, created_at = excluded.created_at`,
    )
    .bind(requestId, owner, JSON.stringify(answers), now())
    .run()
  return c.json({ ok: true })
})
