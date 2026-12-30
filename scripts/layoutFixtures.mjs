// Made-up chats for scripts/checkLayout.mjs: long titles, wide tables, long
// lines of code, and replies held at every kind of question. The page's own
// requests are answered with them, so the check needs no database or model and
// changes nothing.

export const NOW = Date.UTC(2026, 11, 22, 12, 0, 0)
const MIN = 60_000

const chat = (id, title, ago, more = {}) => ({
  id, title, model: 'layout-large', createdAt: NOW - ago * MIN - MIN, updatedAt: NOW - ago * MIN, projectId: null, workdir: null, pinned: false, archived: false, ...more,
})

const shopTool = {
  kind: 'api', description: 'Orders and customers of the shop. Zamówienia i klienci sklepu.', address: 'https://api.shop.example.com/admin/v2', secret: 'SHOP_API_KEY',
  actions: [
    { name: 'find_orders', description: 'The orders of one customer, newest first: number, date, total and state', method: 'GET', path: '/customers/{customer}/orders?status=open', reads: true, parameters: [{ name: 'customer', type: 'string', description: 'The name or the number of the customer', required: true, in: 'path' }, { name: 'page', type: 'integer', description: '1 for the newest 20', required: false, in: 'query' }] },
    { name: 'send_reminder', description: 'Sends the customer a mail about an unpaid order', method: 'POST', path: '/orders/{order}/reminders', reads: false, parameters: [{ name: 'order', type: 'string', description: '', required: true, in: 'path' }, { name: 'words', type: 'string', description: 'The text of the mail', required: false, in: 'body' }] },
  ],
}
const reportTool = { kind: 'program', description: 'Sums up the sales of a month', language: 'javascript', secrets: ['SHOP_DATABASE_URL'], timeout: 120, parameters: [{ name: 'month', type: 'string', description: 'Such as 2026-11', required: true }] }
const reportScript = `let text = ''
for await (const part of process.stdin) text += part
const { month } = JSON.parse(text)
const answer = await fetch(process.env.SHOP_DATABASE_URL + '/sales?month=' + encodeURIComponent(month) + '&fields=number,date,total,currency')
if (!answer.ok) {
  console.error(\`The service answered \${answer.status}.\`)
  process.exit(1)
}
const sales = await answer.json()
console.log(JSON.stringify({ month, count: sales.length, total: sales.reduce((sum, sale) => sum + sale.total, 0) }))
`
const ownTool = (source, name, state, tool, more = {}) => ({ id: `${source}:${name}`, name, source, state, digest: 'd', trusted: false, tool, script: '', missing: [], ...more })

const conversations = [
  chat('long', 'Move the billing service to the new queue and keep the old endpoint alive', 3, { pinned: true, workdir: '/home/ada/work/billing-service-with-a-long-name' }),
  chat('approval', 'Clean up the release branch', 5, { working: true, needsApproval: true }),
  chat('secret', 'Build a small chat app with an AI model', 10, { working: true, needsApproval: true, projectId: 'shop' }),
  chat('approval-secret', 'Run the script with the key', 11, { working: true, needsApproval: true }),
  chat('approval-tool', 'Connect the shop so you can look up orders', 11, { working: true, needsApproval: true }),
  chat('approval-tool-change', 'Let the report tool take a month', 11, { working: true, needsApproval: true }),
  chat('approval-tool-big', 'Tidy up the report tool', 11, { working: true, needsApproval: true }),
  chat('approval-own', 'Look up the last orders', 11, { working: true, needsApproval: true }),
  chat('questions', 'Plan a garden for a north-facing balcony', 9, { working: true, needsApproval: true }),
  chat('plan', 'Add dark mode to the marketing site', 12, { working: true, needsApproval: true }),
  chat('busy', 'Research battery recycling', 14, { working: true }),
  chat('p1', 'Fix the flaky login test', 60, { projectId: 'shop' }),
  chat('p2', 'Which database index does the orders page need?', 90, { projectId: 'shop' }),
  chat('p3', 'Averylongtitleinaprojectwithoutanyspacesthatcannotbewrappedanywhereatall', 100, { projectId: 'shop', needsApproval: true, working: true }),
  chat('p4', 'Write the release notes for the autumn sale', 200, { projectId: 'shop' }),
  chat('p5', 'Compare the payment providers', 300, { projectId: 'shop' }),
  chat('p6', 'Slow product search', 3 * 24 * 60, { projectId: 'shop' }),
  chat('p7', 'Move the pictures to the new storage', 400 * 24 * 60, { projectId: 'shop' }),
  chat('p8', 'What the shop is built with', 500, { projectId: 'shop', pinned: true }),
  chat('p9', 'First sketch of the start page', 50 * 24 * 60, { projectId: 'shop', archived: true }),
  chat('d1', 'How do I make cold brew coffee at home?', 26 * 60),
  chat('d2', 'Translate the onboarding emails', 27 * 60),
  chat('d3', 'Averylongtitlewithoutanyspacesthatcannotbewrappedanywhereatall', 28 * 60),
  ...Array.from({ length: 8 }, (_, i) => chat(`o${i}`, `Older chat number ${i + 1}`, (4 + i) * 24 * 60)),
  chat('a1', 'An archived chat', 40 * 24 * 60, { archived: true }),
]

const projects = [
  { id: 'shop', name: 'Shop front', path: '/home/ada/work/customers/shop-front/packages/web-application', instructions: 'Use TypeScript.', createdAt: NOW, updatedAt: NOW },
  { id: 'notes', name: 'Reading notes', path: '', instructions: '', createdAt: NOW, updatedAt: NOW - 200 * 24 * 60 * MIN },
  { id: 'empty', name: 'A project with a rather long name that somebody typed without thinking of the sidebar', path: 'C:\\Users\\ada\\code\\empty', instructions: '', createdAt: NOW, updatedAt: NOW - 300 * 24 * 60 * MIN },
]

const table = `| Region | Orders | Refunds | Average basket | Slowest page | Owner |
| --- | ---: | ---: | ---: | --- | --- |
| Northern Europe | 12,480 | 214 | €48.20 | /checkout/payment | Ada Lovelace |
| Southern Europe | 9,102 | 330 | €39.75 | /products/search | Grace Hopper |
| North America | 21,877 | 512 | €61.10 | /checkout/address | Alan Turing |`

const code = `\`\`\`ts
export async function drainQueue(queue: Queue<BillingEvent>, handlers: Record<BillingEvent['type'], Handler>, options: DrainOptions = {}): Promise<DrainReport> {
  const report = { done: 0, failed: [] as string[] }
  for await (const event of queue.read({ batch: options.batch ?? 50 })) {
    await handlers[event.type](event)
    report.done++
  }
  return report
}
\`\`\``

const plan = `## Goal\n\nMove the jobs without losing one.\n\n1. Write to both queues.\n2. Compare the results for a day.\n3. Read from the new queue only.\n\n${code}\n\n${table}`

const tool = (id, name, input, output, more = {}) => ({ id, name, status: 'completed', input, output, ...more })
const step = (value, ms = 1200) => ({ kind: 'tool', tool: value, startedAt: NOW - 5 * MIN, ms })
const picture = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="700"><rect width="1200" height="700" fill="#7a8f6a"/><circle cx="600" cy="350" r="220" fill="#e8d9a8"/></svg>')}`

/** Eight requests over three minutes, with a tool after each but the last. */
const speed = {
  average: 128.4, highest: 191, lowest: 9.2, firstTokenMs: 2_400, firstTokenAverageMs: 1_900, writingMs: 82_000, waitingMs: 15_200, toolsMs: 86_800, totalMs: 184_000,
  estimated: true, hidden: 12_480, requests: 9, measured: 8,
  points: Array.from({ length: 80 }, (_, n) => ({ ms: 2_900 + n * 1_000 + Math.floor(n / 10) * 14_000, rate: n === 33 ? 191 : n === 57 ? 9.2 : 110 + ((n * 37) % 50), round: Math.floor(n / 10) })),
  pauses: Array.from({ length: 7 }, (_, n) => ({ from: 12_400 + n * 24_000, to: 24_800 + n * 24_000, tools: n % 2 ? ['mcp__a_server_with_a_long_name__search_everything', 'read_file'] : ['run_command'] })),
}
const work = [
  { kind: 'thought', text: 'The old endpoint has to stay. First see who calls it.', startedAt: NOW - 5 * MIN, ms: 4000 },
  step(tool('t1', 'run_command', { command: 'grep -rn "enqueueInvoice" packages/billing/src packages/web/src --include=*.ts | sort | uniq -c | sort -rn | head -40' }, 'packages/billing/src/invoices/createInvoice.ts:118:  await enqueueInvoice(invoice, { retry: 5 })\npackages/web/src/routes/checkout.ts:42:  enqueueInvoice(order)\n')),
  step(tool('t2', 'read_file', { path: 'packages/billing/src/invoices/createInvoice.ts' }, 'import { enqueueInvoice } from "../queue"\n\nexport const createInvoice = async (order: Order) => {\n  const invoice = await buildInvoiceFromOrderAndCustomerDetails(order, order.customer, { currency: order.currency, locale: order.locale })\n  return invoice\n}\n')),
  { kind: 'note', text: 'Two places call it. I will add the new queue beside the old one.', startedAt: NOW - 4 * MIN, ms: 0 },
  step(tool('t3', 'edit_file', { path: 'packages/billing/src/queue.ts', old_text: 'export const enqueueInvoice = (invoice: Invoice) => oldQueue.send(invoice)', new_text: 'export const enqueueInvoice = async (invoice: Invoice) => {\n  await Promise.all([oldQueue.send(invoice), newQueue.send({ type: "invoice.created", invoice, at: Date.now() })])\n}' }, 'Edited packages/billing/src/queue.ts')),
  step(tool('t4', 'web_search', { query: 'at least once delivery queue idempotency key' }, '1. Idempotency keys explained\nhttps://example.com/articles/idempotency-keys-for-queues-and-payments-explained\nHow to make a consumer safe to run twice.\n\n2. Delivery guarantees\nhttps://example.org/delivery\nAt least once, at most once.')),
  step(tool('t5', 'run_command', { command: 'bun test packages/billing' }, '', { status: 'error', error: 'exit 1: expected 3 invoices, got 2' })),
  step(tool('t6', 'present_plan', { title: 'Move billing to the new queue', plan }, 'The person chose auto mode.')),
  step(tool('t7', 'attach_file', { path: 'report.png' }, 'Attached report.png', {
    attachments: [
      { name: 'orders-per-region.svg', path: 'orders-per-region.svg', kind: 'image', bytes: 48_200, mediaType: 'image/svg+xml', url: picture, downloadUrl: picture, caption: 'Orders per region over the last four weeks, all shops together' },
      { name: 'a-rather-long-file-name-for-the-migration-report-2026-12-22.csv', path: 'migration.csv', kind: 'file', bytes: 18_400, mediaType: 'text/csv', url: 'data:text/csv,a', downloadUrl: 'data:text/csv,a' },
    ],
  })),
]

const message = (conversationId, id, role, content, ago, more = {}) => ({ id, conversationId, role, content, model: role === 'assistant' ? 'layout-large' : null, interrupted: false, createdAt: NOW - ago * MIN, ...more })

const longMessages = [
  message('long', 'm1', 'user', 'Move the billing service to the new queue. Keep the old endpoint alive, other teams call it.\n\nThe address is https://intranet.example.com/teams/payments/runbooks/billing-service/how-to-move-queues?version=2026-12&view=full#step-by-step', 9),
  message('long', 'm2', 'assistant', `Both queues now get every invoice.\n\n### What changed\n\n- \`packages/billing/src/invoices/createInvoice.ts\` writes to **both** queues\n- The old endpoint answers as before\n- One test fails and shows a real bug: [the refund path](https://example.com) skips the queue\n\n${code}\n\n${table}\n\n> Nothing was deployed.\n\nThe chance of a double send is $p = 1 - (1 - q)^{n}$ and over a month:\n\n$$\\sum_{i=1}^{n} \\binom{n}{i} q^{i} (1-q)^{n-i} = 1 - (1-q)^{n} \\approx nq - \\frac{n(n-1)}{2} q^2 + \\frac{n(n-1)(n-2)}{6} q^3$$`, 6, {
    activity: [
      ...work,
      step(tool('t8', 'request_secret', { name: 'QUEUE_KEY' }, 'Secret added: BILLING_QUEUE_PRODUCTION_KEY. The person saved it.')),
      step(tool('t9', 'request_secret', { name: 'OLD_QUEUE_KEY' }, 'Secret request declined: OLD_QUEUE_KEY. The person said no.')),
    ], durationMs: 184_000, usage: { prompt: 48_210, completion: 2_310, cached: 30_000 }, cost: 0.084, speed,
  }),
  { ...message('long', 'm3', 'user', 'Tests finished', 5), kind: 'task', meta: { taskId: 'k1', kind: 'command', title: 'bun test packages/billing --coverage --reporter=verbose', status: 'failed', summary: 'expected 3 invoices, got 2\n  at refund.test.ts:41', exitCode: 1 } },
  { ...message('long', 'm4', 'user', 'The refund path is ready for you.', 5), kind: 'message', meta: { from: { kind: 'subagent', id: 's1', title: 'Refund path' } } },
  message('long', 'm5', 'user', 'Fix the refund path too', 4),
  message('long', 'm6', 'assistant', 'I started with the refund handler, and', 3, { interrupted: true, activity: work.slice(0, 2), durationMs: 21_000 }),
]

const start = (id, title) => ({
  type: 'start', conversation: conversations.find((item) => item.id === id), userMessage: message(id, `${id}-u`, 'user', title, 2), assistantMessageId: `${id}-a`, startedAt: NOW - 2 * MIN,
})
const runningTool = (value) => ({ type: 'tool', tool: { ...value, status: 'running', output: undefined } })
const todos = { type: 'todos', todos: [
  { text: 'Read what is there', status: 'done' },
  { text: 'Compare the options and write down what each would cost over two years', status: 'in_progress' },
  { text: 'Write the summary', status: 'pending' },
] }

const live = {
  approval: [start('approval', 'Clean up the release branch'), { type: 'delta', text: 'I am ready to delete the merged branches.' }, todos, runningTool(tool('c1', 'run_command', { command: 'git push origin --delete release/2026-11-billing-queue-migration release/2026-10-hotfix-refunds' })), { type: 'approval', approval: { id: 'c1', tool: 'run_command', input: { command: 'git push origin --delete release/2026-11-billing-queue-migration release/2026-10-hotfix-refunds' } } }],
  questions: [start('questions', 'Plan a garden for a north-facing balcony'), runningTool(tool('c2', 'ask_questions', {})), { type: 'questions', request: { id: 'c2', questions: [
    { id: 'q1', title: 'How much time do you want to spend on it each week?', description: 'Shade plants need little, vegetables need more.', multiple: false, options: [
      { id: 'a', label: 'A few minutes', description: 'Ferns, hostas and ivy that look after themselves' },
      { id: 'b', label: 'About an hour', description: 'Room for herbs and a few salads' },
      { id: 'c', label: 'As much as it takes' },
    ] },
    { id: 'q2', title: 'What should grow there?', multiple: true, options: [{ id: 'a', label: 'Flowers' }, { id: 'b', label: 'Herbs' }, { id: 'c', label: 'Something to eat' }] },
  ] } }],
  secret: [start('secret', 'Build a small chat app with an AI model'), runningTool(tool('c5', 'request_secret', { name: 'OPENAI_API_KEY' })), { type: 'secret', request: { id: 'c5', conversationId: 'secret', projectId: 'shop', scope: 'project', name: 'OPENAI_API_KEY', label: '', kind: 'bearer', host: 'api.openai.com', header: 'Authorization', prefix: 'Bearer', username: '', note: 'The chat app sends its questions with it. You find it at platform.openai.com under API keys.' } }],
  'approval-tool': [start('approval-tool', 'Connect the shop so you can look up orders'), { type: 'approval', approval: { id: 'c7', tool: 'create_own_tool', input: {}, own: { what: 'create', name: 'shop-orders', source: 'user', folder: '/home/ada/.sircode/tools/shop-orders', tool: shopTool, script: '' } } }],
  'approval-tool-change': [start('approval-tool-change', 'Let the report tool take a month'), { type: 'approval', approval: { id: 'c8', tool: 'update_own_tool', input: {}, own: { what: 'update', name: 'monthly-report', source: 'project', folder: '/home/ada/work/shop/.sircode/tools/monthly-report', tool: reportTool, script: reportScript, before: { tool: reportTool, script: reportScript, allowed: true }, diff: { definition: [], script: reportScript.split('\n').flatMap((line, at) => (at === 2 ? [{ type: 'del', line: 'const month = new Date().toISOString().slice(0, 7)' }, { type: 'add', line }] : [{ type: 'eq', line }])) } } } }],
  'approval-tool-big': [start('approval-tool-big', 'Tidy up the report tool'), { type: 'approval', approval: { id: 'c10', tool: 'update_own_tool', input: {}, own: { what: 'update', name: 'monthly-report', source: 'project', folder: '/home/ada/work/shop/.sircode/tools/monthly-report', tool: reportTool, script: reportScript, before: { tool: reportTool, script: '', allowed: true }, uncompared: true, covers: true } } }],
  'approval-own': [start('approval-own', 'Look up the last orders'), { type: 'approval', approval: { id: 'c9', tool: 'own__shop-orders__find_orders', input: { customer: 'Ada Lovelace', page: 2 }, detail: 'GET https://api.shop.example.com/admin/v2/customers/Ada%20Lovelace/orders?status=open&page=2', secrets: ['SHOP_API_KEY'], always: undefined } }],
  'approval-secret': [start('approval-secret', 'Run the script with the key'), runningTool(tool('c6', 'run_command', { command: 'node chat.mjs' })), { type: 'approval', approval: { id: 'c6', tool: 'run_command', input: { command: 'node scripts/chat.mjs --model layout-large \\\n  --question "What is the weather like in the mountains today, and what should I pack?"', secrets: ['OPENAI_API_KEY', 'SHOP_DATABASE_URL'] }, secrets: ['OPENAI_API_KEY', 'SHOP_DATABASE_URL'] } }],
  plan: [start('plan', 'Add dark mode to the marketing site'), runningTool(tool('c3', 'present_plan', { title: 'Dark mode for the marketing site', plan })), { type: 'plan', request: { id: 'c3', title: 'Dark mode for the marketing site', plan } }],
  busy: [start('busy', 'Research battery recycling'), todos, { type: 'reasoning', text: 'Looking for primary sources first.' }, runningTool(tool('c4', 'run_command', { command: 'python3 collect.py --years 2020-2026 --output results/battery-recycling.csv' })), { type: 'delta', text: 'So far three methods stand out.' }],
}

const subagent = (id, title, more = {}) => ({
  id, conversationId: 'busy', parentId: null, depth: 1, title, task: `${title}: read the sources and report what each says about cost, yield and safety.`, status: 'running', result: '', error: '', model: 'layout-large', effort: 'high', activity: 'Running fetch_url…', queued: 1, approvals: 'ask', createdAt: NOW - 3 * MIN, updatedAt: NOW - MIN, pendingApproval: null, ...more,
})
const helpers = [
  subagent('s1', 'Hydrometallurgy'),
  subagent('s2', 'Direct recycling and everything the national laboratories wrote about it', { pendingApproval: { id: 'x1', tool: 'http_request', input: { method: 'POST', url: 'https://api.example.org/v1/search?topic=direct-recycling&limit=100' }, createdAt: NOW } }),
  subagent('s3', 'Orders of the shop', { pendingApproval: { id: 'x2', tool: 'own__shop-orders__find_orders', input: { customer: 'Ada Lovelace', page: 2 }, detail: 'GET https://api.shop.example.com/admin/v2/customers/Ada%20Lovelace/orders?status=open&page=2', secrets: ['SHOP_API_KEY'], createdAt: NOW } }),
]

const contextParts = [
  ['system', 'System prompt', 3200], ['tools', 'Tools', 9400, [['run_command', 900], ['edit_file', 700]]], ['memory', 'Memory', 400], ['files', 'Files', 5400, [['packages/billing/a-folder-with-a-long-name/AGENTS.md', 3100], ['~/.sircode/SIR.md', 2300]]], ['skills', 'Skills', 1100], ['summary', 'Summary', 2100], ['messages', 'Messages', 31000], ['buffer', 'Room for the reply', 12000], ['free', 'Free', 135400],
].map(([id, label, tokens, items]) => ({ id, label, tokens, ...(items ? { items: items.map(([name, size]) => ({ label: name, tokens: size, ...(id === 'files' ? { path: `/home/ada/${name}`, editable: true, cut: size > 3000 } : {}) })) } : {}) }))
Object.assign(contextParts.find((part) => part.id === 'files'), {
  joined: [{ label: 'docs/SIR.md', path: '/home/ada/docs/SIR.md', tokens: 90, editable: true }],
  problems: ['There is no folder at /home/ada/work/customers/a-folder-that-was-moved-away, so its files are not used. Choose another folder for the chat or its project.'],
})

const period = { tokens: 512_000, input: 470_000, output: 42_000, cached: 300_000, cost: 1.92, replies: 38, unpriced: false }
const insights = { basis: 'cost', partial: false, contributors: [
  { id: 'long', label: 'Long chats without compacting', percent: 46, detail: '14 replies were sent with more than 100k tokens of context.', tip: 'Compact sooner, so each reply carries less.', estimate: { percent: 21, how: 'at 100k' }, action: { kind: 'autocompact', tokens: 100_000 } },
  { id: 'chat', label: 'One chat', percent: 31, detail: 'Move the billing service to the new queue', tip: 'Clear it, or start a new one.', action: { kind: 'open-chat', id: 'long', title: 'Move the billing service to the new queue' } },
] }

const usage = {
  replies: 14, toolCalls: 86, tokens: 512_340, cost: 1.92, input: 470_000, output: 42_340, cached: 300_000, cacheWrite: 0, reasoning: 9000, unpriced: false,
  last: { tokens: 50_520, cost: 0.084 }, replaced: { tokens: 12_000, cost: 0.02 }, helpers: { runs: 3, tokens: 80_000, cost: 0.21 }, other: { tokens: 3000, cost: 0.002 }, uncertain: false,
  models: [{ model: 'layout-large', replies: 14, tokens: 512_340, cost: 1.92 }], context: { used: 47_000, limit: 200_000 },
}

const model = (id, name, provider, more = {}) => ({ id, name, description: 'Good at long work with tools', available: true, provider, images: true, multiplier: 1, efforts: ['low', 'medium', 'high', 'max'], ...more })

const secret = (id, name, more = {}) => ({ id, scope: 'project', scopeId: 'shop', placeName: 'Shop front', name, label: '', kind: 'bearer', host: '', header: 'Authorization', prefix: 'Bearer', username: '', env: true, withoutAsking: false, note: '', createdAt: NOW, updatedAt: NOW, usedAt: null, ...more })

export const fixtures = {
  '/me': { user: { sub: 'layout', name: 'Ada', email: 'ada@example.com' }, capabilities: { ai: true, database: true }, usage: { used: 12, limit: 50, resetsAt: NOW + 12 * 60 * MIN } },
  '/models': { items: [model('layout-large', 'Layout Large 5.2 Preview', 'OpenAI'), model('layout-small', 'Layout Small', 'OpenAI', { multiplier: 3 }), ...Array.from({ length: 12 }, (_, i) => model(`other-${i}`, `Other model ${i + 1}`, 'My own server')), model('off', 'Not connected', 'Mistral', { available: false })] },
  '/conversations': { items: conversations },
  '/projects': { items: projects },
  '/project-memory': {
    root: '/home/ada/work/customers/shop-front', project: '/home/ada/work/customers/shop-front', home: '/home/ada', offline: false, blocked: [],
    files: [{ path: '/home/ada/.sircode/SIR.md', scope: 'user', chars: 812 }, { path: '/home/ada/work/customers/shop-front/AGENTS.md', scope: 'project', chars: 4210 }],
  },
  '/chat/running': { items: Object.keys(live).map((id) => ({ conversationId: id, replyId: `${id}-a`, waiting: id !== 'busy' })) },
  '/memory': {
    facts: [{ id: 'f1', topic: 'Language', value: 'Prefers short answers in plain English, with metric units and links to primary sources.', updatedAt: NOW }, { id: 'f2', topic: 'Editor', value: 'Uses Vim', updatedAt: NOW }],
    notes: [{ id: 'n1', title: 'Release checklist for the web application', description: 'What to do before and after each release, with the people to tell', updatedAt: NOW }],
  },
  '/usage/report': { chat: period, today: period, week: period, month: period, insights: { day: insights, week: insights }, countedSince: NOW - 9e8 },
  '/usage/limits': { limits: { plan: 'Go', limits: [{ id: 'rolling', label: '5-hour limit', percent: 82, resetsAt: NOW + 90 * MIN }, { id: 'weekly', label: 'Weekly limit', percent: 41, resetsAt: NOW + 9e8 / 2 }] } },
  '/providers': {
    items: [
      { id: 'c1', name: 'My own server', kind: 'chat', provider: 'custom', baseUrl: 'https://models.internal.example.com/openai/compatible/v1', models: Array.from({ length: 12 }, (_, i) => `other-${i}`), keyHint: '4f2a', createdAt: NOW },
      { id: 'c2', name: 'OpenAI', kind: 'chat', provider: 'openai', baseUrl: 'https://api.openai.com/v1', models: ['layout-large', 'layout-small'], keyHint: '91bc', createdAt: NOW },
    ],
    chatgpt: { connected: false, models: [] }, opencode: { connected: false, email: '', organization: '' }, builtin: true,
  },
  '/providers/keys': { place: { kind: 'windows', left: 0, kept: 2 } },
  '/mentions': {
    files: ['packages/billing/src/invoices/createInvoice.ts', 'README.md'].map((ref) => ({ kind: 'file', ref, label: ref.split('/').pop(), detail: ref })),
    attachments: [], artifacts: [], chats: [{ kind: 'chat', ref: 'long', label: 'Move the billing service to the new queue and keep the old endpoint alive', updatedAt: NOW }],
  },
  '/schedules': {
    items: [
      { id: 'd1', name: 'Morning summary of the payments channel and the open pull requests', prompt: 'Read the payments channel and list what needs an answer today.', cron: '0 8 * * 1-5', runOnceAt: null, timezone: 'Europe/Warsaw', projectId: 'p1', workdir: null, model: '', approvals: 'ask', newChat: true, enabled: true, nextRunAt: NOW + 600 * MIN, lastRunAt: NOW - 800 * MIN, lastStatus: 'error', lastError: 'The model did not answer in time. The task tries again at its next time.', lastConversationId: 'long', createdAt: NOW },
      { id: 'd2', name: 'Backup', prompt: 'Copy the notes.', cron: null, runOnceAt: NOW + 90 * MIN, timezone: 'Europe/Warsaw', projectId: null, workdir: '/home/ada/documents/notes-with-a-long-folder-name', model: 'layout-small', approvals: 'plan', newChat: false, enabled: false, nextRunAt: null, lastRunAt: null, lastStatus: '', lastError: '', lastConversationId: null, createdAt: NOW },
    ],
  },
  '/rules': {
    items: [
      { id: 'r1', effect: 'allow', tool: 'run_command', match: 'bun test packages/billing/src/invoices/createInvoice.test.ts *', scope: 'project', place: 'p1', placeName: 'Shop front', createdAt: NOW },
      { id: 'r2', effect: 'deny', tool: 'files', match: '/home/ada/documents/private-and-not-for-the-assistant', scope: 'all', place: '', placeName: '', createdAt: NOW },
    ],
  },
  '/secrets': {
    protection: 'file', pin: true, retired: 3,
    items: [
      secret('k1', 'OPENAI_API_KEY', { label: 'Test account, 5 dollars a month', host: 'api.openai.com', usedAt: NOW }),
      secret('k2', 'SHOP_FRONT_PRODUCTION_DATABASE_CONNECTION_STRING_WITH_A_LONG_NAME', { kind: 'value', header: '', prefix: '', scope: 'all', scopeId: '', withoutAsking: true }),
      secret('k3', 'MAIL', { kind: 'basic', username: 'ada@example.com', host: 'mail.internal.example.com', env: false, placeName: null, locked: 'Open the desktop app to use this.' }),
    ],
  },
  '/commands': {
    root: '/home/ada/shop', home: '/home/ada', skipped: [{ path: '/home/ada/.sircode/commands/a file with spaces.md', reason: 'name' }],
    commands: [{ name: 'review:release', scope: 'user', path: '/home/ada/.sircode/commands/review/release.md', description: 'Read the changes since the last release and list what could break', argumentHint: '<branch> [folder]', model: '', body: 'Review $1.', content: 'Review $1.' }],
  },
  '/mcp': {
    file: '/home/ada/.sircode/mcp.json', problems: ['The server “old” has neither a command nor an address.'],
    servers: [
      { id: 'user:github', name: 'github', source: 'user', state: 'ready', settings: { command: 'npx', args: ['-y', '@example/a-server-with-a-long-package-name'], env: {} }, trusted: false, tools: [{ name: 'create_issue', title: 'Create issue', description: 'Open an issue', readOnly: false }, { name: 'search', title: 'Search', description: 'Search', readOnly: true }] },
      { id: 'user:docs', name: 'docs', source: 'user', state: 'error', error: 'https://docs.internal.example.com/mcp/v1/stream answered with 503.', settings: { url: 'https://docs.internal.example.com/mcp/v1/stream', headers: {} }, trusted: false, tools: [] },
    ],
  },
  '/own-tools': {
    folders: { user: '/home/ada/.sircode/tools', project: '/home/ada/work/shop/.sircode/tools' }, problems: ['The folder “old tools” has a name a tool cannot have.'],
    tools: [
      ownTool('user', 'shop-orders', 'on', shopTool),
      ownTool('user', 'monthly-report', 'on', reportTool, { script: reportScript, missing: ['SHOP_DATABASE_URL'], hidden: true }),
      ownTool('user', 'weather', 'off', { ...shopTool, secret: '', description: 'Weather forecasts for a place' }),
      { id: 'user:invoices', name: 'invoices', source: 'user', state: 'broken', error: 'tool.json: Action 2, parameter 1: write {customer_number} into the path.', trusted: false, missing: [] },
      ownTool('project', 'monthly-report', 'ask', reportTool, { script: reportScript, changed: true }),
    ],
  },
  '/queue': { items: [] },
  '/subagents': { items: [] },
}

const page = (id) => {
  const conversation = conversations.find((item) => item.id === id)
  return conversation && { conversation, messages: id === 'long' ? longMessages : live[id] ? [live[id][0].userMessage] : [message(id, `${id}-1`, 'user', conversation.title, 30), message(id, `${id}-2`, 'assistant', 'It works now.', 29)], marks: id === 'long' ? [{ id: 'k', kind: 'compact', text: '/compact · 12 messages summarized', createdAt: NOW - 8 * MIN }] : [] }
}
for (const { id } of conversations) {
  fixtures[`/conversations/${id}`] = page(id)
  fixtures[`/conversations/${id}/usage`] = usage
  fixtures[`/conversations/${id}/context`] = { limit: 200_000, window: 400_000, compactAt: 188_000, used: 52_600, measured: 52_100, parts: contextParts }
}
fixtures['/conversations/new/context'] = { limit: 200_000, window: 400_000, compactAt: 188_000, used: 19_500, parts: contextParts.filter((part) => part.id !== 'messages') }
fixtures['/memory/notes/n1'] = { note: { ...fixtures['/memory'].notes[0], content: plan } }
fixtures['/subagents?conversationId=busy'] = { items: helpers }
for (const helper of helpers) fixtures[`/subagents/${helper.id}`] = { subagent: helper, messages: [{ id: 'sm1', role: 'user', content: helper.task, createdAt: NOW }, { id: 'sm2', role: 'assistant', content: `Three sources so far.\n\n${table}\n\n${code}`, createdAt: NOW, tools: [{ name: 'fetch_url', status: 'completed' }, { name: 'web_search', status: 'error' }] }] }
fixtures['/queue?conversationId=busy'] = { items: [{ id: 'w1', content: 'Then compare the prices per kilogram for each of the three methods and add a chart', createdAt: NOW }, { id: 'w2', content: 'Send me the summary', createdAt: NOW }] }

/** Runs in the page before the app: answers its requests from the fixtures. */
export function installFixtures({ fixtures, live }) {
  const real = window.fetch.bind(window)
  window.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href)
    if (!url.pathname.startsWith('/api/')) return real(input, init)
    const path = url.pathname.slice(4)
    const events = path.startsWith('/chat/live/') && live[path.slice(11)]
    if (events) {
      // The reply stays open, as one that waits does.
      const body = new ReadableStream({ start: (out) => out.enqueue(new TextEncoder().encode(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''))) })
      return Promise.resolve(new Response(body, { headers: { 'content-type': 'text/event-stream' } }))
    }
    if (path === '/secrets/unlock') return Promise.resolve(Response.json({ token: 't', until: 0 }))
    if (path.startsWith('/secrets/') && path.endsWith('/reveal')) return Promise.resolve(Response.json({ value: 'a-made-up-value-that-is-long-enough-to-wrap-on-a-narrow-phone-screen-4f2a91bc' }))
    if (init?.method && init.method !== 'GET') return Promise.resolve(Response.json({ ok: true }))
    const chatOnly = `${path}?conversationId=${url.searchParams.get('conversationId')}`
    const found = fixtures[chatOnly] ?? fixtures[path]
    return found ? Promise.resolve(Response.json(found)) : real(input, init)
  }
}

export const liveReplies = live
