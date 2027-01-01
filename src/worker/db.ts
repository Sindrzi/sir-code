import type { MiddlewareHandler } from 'hono'

import { DAILY_MESSAGE_LIMIT, isApprovalMode, isCostLimit, isEffortLevel, isModelMode } from '../shared/config'
import { fold } from '../shared/fold'
import type { ActivityStep, Conversation, Message, ReplySpeed, ToolCall, TokenUsage } from '../shared/types'
import type { AppContext, Env } from './env'
import { readSpeed } from './speed'

export { titleFrom } from '../shared/title'

// Schema lives with the Worker: D1 has no migration tool, so
// tables are created on the first request of each isolate. Add new statements
// at the end; never edit existing ones in place once deployed.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    owner_sub TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    title TEXT NOT NULL,
    model TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS conversations_owner ON conversations(owner_sub, updated_at DESC)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    model TEXT,
    interrupted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS messages_conversation ON messages(owner_sub, conversation_id, created_at)`,
  // The daily usage count: replies generated per owner per day.
  `CREATE INDEX IF NOT EXISTS messages_owner_role_created ON messages(owner_sub, role, created_at)`,
  // What the model did on the way to an answer: its reasoning and the tools it
  // called. Beside the message rather than in `content`, which stays the answer.
  `CREATE TABLE IF NOT EXISTS message_meta (
    message_id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    reasoning TEXT NOT NULL DEFAULT '',
    tools TEXT NOT NULL DEFAULT '[]'
  )`,
  // The reply's working timeline, in order: its thoughts and tool calls with
  // their durations. The answer itself stays in `messages.content`.
  `CREATE TABLE IF NOT EXISTS message_activity (
    message_id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    steps TEXT NOT NULL DEFAULT '[]',
    duration_ms INTEGER NOT NULL DEFAULT 0
  )`,
  // A person's own instructions, added to the system prompt of every chat.
  `CREATE TABLE IF NOT EXISTS user_settings (
    owner_sub TEXT PRIMARY KEY,
    instructions TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`,
  // Who the person says they are (shared/profile.ts), as JSON, and their picture
  // as a small data URL. `asked_at`: when the first-start questions were over.
  `CREATE TABLE IF NOT EXISTS user_profiles (
    owner_sub TEXT PRIMARY KEY,
    data TEXT NOT NULL DEFAULT '{}',
    picture TEXT NOT NULL DEFAULT '',
    asked_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  // The answer to "may this dangerous tool run?", written by the app while a
  // reply waits for it.
  `CREATE TABLE IF NOT EXISTS tool_approvals (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    decision TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  // The person's answers to ask_questions, written by the app while the reply
  // that asked waits for them. Deleted once the reply has read them.
  `CREATE TABLE IF NOT EXISTS question_answers (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    answers TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  // The person's decision on a plan from present_plan: 'auto', 'ask' or
  // 'keep', with what they want changed. Deleted once the reply has read it.
  `CREATE TABLE IF NOT EXISTS plan_decisions (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    decision TEXT NOT NULL,
    feedback TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  // Subagents: helpers a reply starts. They keep their own task, status and
  // transcript, stay listed when idle, and can be stopped, resumed or given
  // another task. parent_id is the subagent that started them, or NULL for
  // one started by the chat itself.
  `CREATE TABLE IF NOT EXISTS subagents (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    parent_id TEXT,
    depth INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL,
    task TEXT NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL DEFAULT '',
    approvals TEXT NOT NULL DEFAULT 'ask',
    project_id TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    result TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    activity TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS subagents_conversation ON subagents (owner_sub, conversation_id, created_at)`,
  // What a subagent has said and been told. Read-only in the app.
  `CREATE TABLE IF NOT EXISTS subagent_messages (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    subagent_id TEXT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    meta TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS subagent_messages_session ON subagent_messages (owner_sub, subagent_id, created_at)`,
  // Follow-ups for a subagent: steer joins the current run between rounds,
  // queue waits for the run to finish.
  `CREATE TABLE IF NOT EXISTS subagent_queue (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    subagent_id TEXT NOT NULL,
    message_id TEXT,
    content TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'queue',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS subagent_queue_pending ON subagent_queue (owner_sub, subagent_id, mode, created_at)`,
  // A subagent's dangerous tool waits here for the person's answer. It is a
  // separate table from tool_approvals so the app can show which helper is
  // asking and what it wants to do.
  `CREATE TABLE IF NOT EXISTS subagent_approvals (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    subagent_id TEXT NOT NULL,
    tool TEXT NOT NULL,
    input TEXT NOT NULL DEFAULT '',
    decision TEXT,
    created_at INTEGER NOT NULL,
    decided_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS subagent_approvals_open ON subagent_approvals (owner_sub, subagent_id, decision)`,
  // The person's lasting answers to "may this run?" (rules.ts). place is the
  // chat or the folder the rule holds in, '' for everywhere.
  `CREATE TABLE IF NOT EXISTS permission_rules (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    effect TEXT NOT NULL,
    tool TEXT NOT NULL,
    match TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL,
    place TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS permission_rules_owner ON permission_rules (owner_sub, scope, place)`,
  // Projects: a folder with its own instructions, shared by the chats in it.
  `CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    path TEXT NOT NULL DEFAULT '',
    instructions TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS projects_owner ON projects(owner_sub, updated_at DESC)`,
  // What a reply spent, as the API reported it, and what it cost at the
  // model's prices when it was generated.
  `CREATE TABLE IF NOT EXISTS message_usage (
    message_id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    model TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0
  )`,
  // Small, durable facts about the person (name, language, preferences). They
  // are small enough to travel in every system prompt.
  `CREATE TABLE IF NOT EXISTS user_facts (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    topic TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE(owner_sub, topic)
  )`,
  // Longer notes, one topic each: hobbies, projects, learning progress. Only
  // their titles and descriptions are put in the prompt; the model reads the
  // full text on demand.
  `CREATE TABLE IF NOT EXISTS user_notes (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_notes_title ON user_notes(owner_sub, title COLLATE NOCASE)`,
  // A line in the chat where a command such as /compact was run, with what it
  // did to the context. Marks are not messages and never reach the model.
  `CREATE TABLE IF NOT EXISTS conversation_marks (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS conversation_marks_conversation ON conversation_marks(owner_sub, conversation_id, created_at)`,
  // Directions the person sends into a reply that is still running. The reply
  // takes them between model rounds; the message row is what the chat shows.
  `CREATE TABLE IF NOT EXISTS turn_steering (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    reply_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    images TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    taken INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS turn_steering_reply ON turn_steering(owner_sub, reply_id, taken)`,
  // Follow-up prompts waiting for the reply that is running. The app's Queued
  // panel and the agent's queue tools both read and write these rows.
  `CREATE TABLE IF NOT EXISTS prompt_queue (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    content TEXT NOT NULL,
    images TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS prompt_queue_conversation ON prompt_queue(owner_sub, conversation_id, position)`,
  // AI APIs a person connected. The key is used by the Worker only and never
  // sent back to the app; the browser only ever sees `key_hint`. In the desktop
  // app it is in the system's key manager instead (keyStore.ts).
  `CREATE TABLE IF NOT EXISTS ai_connections (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'chat',
    provider TEXT NOT NULL DEFAULT 'custom',
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    models TEXT NOT NULL DEFAULT '[]',
    key_hint TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS ai_connections_owner ON ai_connections(owner_sub, created_at DESC)`,
  // Sign in with ChatGPT: one account per person, with the tokens the OAuth
  // flow returned. Tokens are used by the Worker and never leave it.
  `CREATE TABLE IF NOT EXISTS chatgpt_accounts (
    owner_sub TEXT PRIMARY KEY,
    email TEXT NOT NULL DEFAULT '',
    client_id TEXT NOT NULL,
    host_id TEXT NOT NULL,
    access_token TEXT NOT NULL,
    refresh_token TEXT NOT NULL DEFAULT '',
    id_token TEXT NOT NULL DEFAULT '',
    scopes TEXT NOT NULL DEFAULT '',
    models TEXT NOT NULL DEFAULT '[]',
    expires_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  // The move of the keys above into the system's key manager: since when one
  // runs, and how often a key was taken out since the file was last cleaned.
  `CREATE TABLE IF NOT EXISTS key_moves (
    owner_sub TEXT PRIMARY KEY,
    running_at INTEGER NOT NULL DEFAULT 0,
    to_clean INTEGER NOT NULL DEFAULT 0
  )`,
  // This database's own id, for the names of its entries in the key manager,
  // which another copy of the app uses too.
  `CREATE TABLE IF NOT EXISTS key_place (
    one INTEGER PRIMARY KEY CHECK (one = 1),
    id TEXT NOT NULL
  )`,
  // Entries that are not as the rows above say: 'gone' was not in the key
  // manager when it was asked for, 'drop' has still to be deleted there.
  `CREATE TABLE IF NOT EXISTS key_notes (
    ref TEXT PRIMARY KEY,
    note TEXT NOT NULL
  )`,
  // Sign in with OpenCode: the account's tokens, and a sign-in that is waiting
  // for the person to approve its code. Neither leaves the Worker.
  `CREATE TABLE IF NOT EXISTS opencode_accounts (
    owner_sub TEXT PRIMARY KEY,
    access_token TEXT NOT NULL,
    refresh_token TEXT NOT NULL DEFAULT '',
    expires_at INTEGER NOT NULL DEFAULT 0,
    org_id TEXT NOT NULL DEFAULT '',
    org_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    renewing_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS opencode_logins (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    device_code TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  // Work that outlives the tool call that started it: a tool or command in the
  // background, one run of a helper, a reply in another chat. subagent_id is
  // the helper to tell when it ends; NULL means the chat. boot names the
  // Worker run that started it, so work lost to a restart can be found.
  `CREATE TABLE IF NOT EXISTS background_tasks (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    subagent_id TEXT,
    reply_id TEXT,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    tool TEXT NOT NULL DEFAULT '',
    ref_id TEXT,
    status TEXT NOT NULL DEFAULT 'running',
    output TEXT NOT NULL DEFAULT '',
    exit_code INTEGER,
    log_path TEXT,
    boot TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL,
    finished_at INTEGER
  )`,
  `CREATE INDEX IF NOT EXISTS background_tasks_conversation ON background_tasks(owner_sub, conversation_id, started_at)`,
  `CREATE INDEX IF NOT EXISTS background_tasks_status ON background_tasks(status, boot)`,
  // Tokens spent outside a reply's own requests (sideUsage.ts): one row per
  // subagent run ('helper', ref_id is the subagent), per chat title and summary,
  // and per reply that was thrown away. A deleted subagent keeps its row here.
  `CREATE TABLE IF NOT EXISTS side_usage (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL,
    effort TEXT NOT NULL DEFAULT '',
    requests INTEGER NOT NULL DEFAULT 0,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    reasoning_tokens INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS side_usage_owner ON side_usage(owner_sub, created_at)`,
  `CREATE INDEX IF NOT EXISTS side_usage_conversation ON side_usage(owner_sub, conversation_id)`,
  // When this database began to keep side_usage: earlier totals lack it.
  `CREATE TABLE IF NOT EXISTS side_usage_since (id INTEGER PRIMARY KEY, at INTEGER NOT NULL)`,
  `INSERT OR IGNORE INTO side_usage_since (id, at) VALUES (1, CAST(strftime('%s', 'now') AS INTEGER) * 1000)`,
  // Prompts that start a chat by themselves (schedules.ts). A task repeats by
  // cron or runs once at run_once_at. conversation_id is the chat its runs
  // continue when new_chat is 0; next_run_at is NULL while nothing is planned.
  `CREATE TABLE IF NOT EXISTS schedules (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    cron TEXT,
    timezone TEXT NOT NULL,
    run_once_at INTEGER,
    project_id TEXT,
    workdir TEXT,
    model TEXT NOT NULL DEFAULT '',
    approvals TEXT NOT NULL DEFAULT 'ask',
    new_chat INTEGER NOT NULL DEFAULT 1,
    conversation_id TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at INTEGER,
    last_status TEXT NOT NULL DEFAULT '',
    last_error TEXT NOT NULL DEFAULT '',
    last_conversation_id TEXT,
    next_run_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS schedules_due ON schedules(owner_sub, enabled, next_run_at)`,
  // The pictures an imported chat brought along, as base64 in parts: a row can
  // hold no more than about 2 MB. The chat names one as `kept:<id>`.
  `CREATE TABLE IF NOT EXISTS chat_pictures (
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    picture_id TEXT NOT NULL,
    part INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (conversation_id, picture_id, part)
  )`,
  // What running replies have done so far (replyDrafts.ts); id is the reply's.
  `CREATE TABLE IF NOT EXISTS reply_drafts (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    boot TEXT NOT NULL,
    replaces INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL DEFAULT '',
    steps TEXT NOT NULL DEFAULT '[]',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    spent TEXT NOT NULL DEFAULT '',
    saved_at INTEGER NOT NULL
  )`,
  // Each chat as it was when it was last the same here and in a place it is
  // synchronised with. It is in the database of the chats on purpose: who loses
  // one loses both, and no missing chat is then taken for a deleted one.
  `CREATE TABLE IF NOT EXISTS sync_state (
    owner_sub TEXT NOT NULL,
    place TEXT NOT NULL,
    name TEXT NOT NULL,
    chat TEXT NOT NULL,
    etag TEXT NOT NULL,
    digest TEXT NOT NULL,
    stamp TEXT NOT NULL,
    PRIMARY KEY (owner_sub, place, name)
  )`,
  // Imports that are being written. One that never ended is cleared (chatFiles.ts).
  `CREATE TABLE IF NOT EXISTS chat_imports (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`,
  // The goal of a chat (goals.ts), one at a time. failures, idle and unread
  // count in a row; started_by is the phone that set it, '' for the computer.
  // pending is what the last reply still waits for: 'judge', or 'go' when the
  // verdict is in and the next reply has not started.
  `CREATE TABLE IF NOT EXISTS goals (
    owner_sub TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    id TEXT NOT NULL,
    version TEXT NOT NULL,
    condition TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT NOT NULL DEFAULT '',
    turns INTEGER NOT NULL DEFAULT 0,
    tokens INTEGER NOT NULL DEFAULT 0,
    tokens_before INTEGER NOT NULL DEFAULT 0,
    failures INTEGER NOT NULL DEFAULT 0,
    idle INTEGER NOT NULL DEFAULT 0,
    unread INTEGER NOT NULL DEFAULT 0,
    pending TEXT NOT NULL DEFAULT '',
    held_since INTEGER,
    check_ins INTEGER NOT NULL DEFAULT 0,
    next_check_at INTEGER,
    moved_at INTEGER NOT NULL,
    boot TEXT NOT NULL,
    started_by TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    PRIMARY KEY (owner_sub, conversation_id)
  )`,
  // The replies generated here, for the daily count: id is the reply's. Apart
  // from the messages, which are copied, imported, replaced and deleted.
  `CREATE TABLE IF NOT EXISTS generations (
    id TEXT PRIMARY KEY,
    owner_sub TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    scheduled INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS generations_owner ON generations(owner_sub, created_at)`,
]

// Midnight UTC, in SQL.
const TODAY = `CAST(strftime('%s', 'now', 'start of day') AS INTEGER) * 1000`
/** When the chat of a row began here: what is older came with a copy or an import. */
const chatBegan = (conversation: string) => `COALESCE((SELECT MAX(c.created_at, c.imported_at) FROM conversations c WHERE c.id = ${conversation}), 0)`

// Columns added after their table was first deployed. SQLite has no
// "ADD COLUMN IF NOT EXISTS", so each runs once and a repeat is ignored.
const MIGRATIONS = [
  // The running summary of a long conversation, and how far into the messages
  // it reaches (the created_at of the newest message it covers).
  `ALTER TABLE conversations ADD COLUMN summary TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE conversations ADD COLUMN summary_up_to INTEGER NOT NULL DEFAULT 0`,
  // Tokens and dollars spent in a conversation, for the sidebar's running total.
  `ALTER TABLE conversations ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN cost REAL NOT NULL DEFAULT 0`,
  // Which project a chat belongs to, and whether it is pinned to the top.
  `ALTER TABLE conversations ADD COLUMN project_id TEXT`,
  `ALTER TABLE conversations ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0`,
  // The prompt size, in tokens, at which a chat is compacted into its summary.
  `ALTER TABLE user_settings ADD COLUMN compact_tokens INTEGER NOT NULL DEFAULT 64000`,
  // Whether a chat's name was already written by the titling model. Existing
  // chats start as named, so their titles are never overwritten.
  `ALTER TABLE conversations ADD COLUMN titled INTEGER NOT NULL DEFAULT 1`,
  // An aside is answered once but kept out of the prompt on later turns; it is
  // still a normal row, so read_history can find it.
  `ALTER TABLE messages ADD COLUMN aside INTEGER NOT NULL DEFAULT 0`,
  // How deep subagents may nest; 1 means a subagent cannot start another.
  `ALTER TABLE user_settings ADD COLUMN subagent_depth INTEGER NOT NULL DEFAULT 1`,
  // The transcript row a queued message belongs to, so a new run can tell
  // which queued work it already has in its history.
  `ALTER TABLE subagent_queue ADD COLUMN message_id TEXT`,
  // What a helper is doing right now, for the list in the app.
  `ALTER TABLE subagents ADD COLUMN activity TEXT NOT NULL DEFAULT ''`,
  // How many helpers one chat may run at once; -1 means unlimited.
  `ALTER TABLE user_settings ADD COLUMN subagent_limit INTEGER NOT NULL DEFAULT 4`,
  // Archived chats leave the sidebar's normal groups without being deleted.
  `ALTER TABLE conversations ADD COLUMN archived INTEGER NOT NULL DEFAULT 0`,
  // The folder a chat works in. Empty means the project's folder, and with no
  // project the whole computer is allowed.
  `ALTER TABLE conversations ADD COLUMN workdir TEXT`,
  // The rest of what a reply spent: prompt-cache writes, thinking tokens, and
  // the tool calls it made with roughly how many tokens they carried. Older
  // rows default to 0; the usage report falls back to message_meta for them.
  `ALTER TABLE message_usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN tool_calls INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN tool_tokens INTEGER NOT NULL DEFAULT 0`,
  // The tool catalog: what a chat opened (and its frozen category order), and
  // the categories the person keeps in every chat.
  `ALTER TABLE conversations ADD COLUMN tool_state TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE user_settings ADD COLUMN pinned_tools TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE subagents ADD COLUMN tool_state TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE user_settings ADD COLUMN smart_tool_search INTEGER NOT NULL DEFAULT 1`,
  // Set when a connection uses a signed-in account instead of a key.
  `ALTER TABLE ai_connections ADD COLUMN account TEXT NOT NULL DEFAULT ''`,
  // A row the person did not write: 'task' is a notice that background work
  // ended, 'message' came from another chat or helper. meta is its card.
  `ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE messages ADD COLUMN meta TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE turn_steering ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
  // 0: this project never had a secret, so it can go without the desktop app
  // being asked. 1: it may have some. NULL: from before this was noted.
  `ALTER TABLE projects ADD COLUMN had_secrets INTEGER`,
  // How the chat last replied, for a reply that starts with nobody watching.
  `ALTER TABLE conversations ADD COLUMN approvals TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE conversations ADD COLUMN effort TEXT NOT NULL DEFAULT ''`,
  // 'ask' on a prompt a phone queued: it is sent in that mode, whatever the chat uses.
  `ALTER TABLE prompt_queue ADD COLUMN approvals TEXT NOT NULL DEFAULT ''`,
  // How the voice mode speaks and listens (shared/voice.ts), and the voices
  // this computer reported.
  `ALTER TABLE user_settings ADD COLUMN voice TEXT NOT NULL DEFAULT ''`,
  // How a reply spent its tokens: the requests it made, the prompt of the first
  // and of the largest one, its effort, and what started it ('' the person,
  // 'task', 'message' 'launch' or 'schedule'). 0 and '' on older rows: not recorded.
  `ALTER TABLE message_usage ADD COLUMN requests INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN first_prompt INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN first_cached INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN peak_prompt INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE message_usage ADD COLUMN effort TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE message_usage ADD COLUMN source TEXT NOT NULL DEFAULT ''`,
  // Set when the reply's message is replaced: its chat, and when it was spent.
  `ALTER TABLE message_usage ADD COLUMN conversation_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE message_usage ADD COLUMN spent_at INTEGER NOT NULL DEFAULT 0`,
  `CREATE INDEX IF NOT EXISTS message_usage_spent ON message_usage(owner_sub, spent_at) WHERE spent_at > 0`,
  // Skills turned off on the Plugins page, by id.
  `ALTER TABLE user_settings ADD COLUMN skills_off TEXT NOT NULL DEFAULT '[]'`,
  // The scheduled task that made this chat; such a chat cannot schedule more.
  `ALTER TABLE conversations ADD COLUMN schedule_id TEXT NOT NULL DEFAULT ''`,
  // Failed runs in a row, and which replies count toward the tasks' share of the day.
  `ALTER TABLE schedules ADD COLUMN failures INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE messages ADD COLUMN scheduled INTEGER NOT NULL DEFAULT 0`,
  // The lasting rules a helper's request could become, as JSON.
  `ALTER TABLE subagent_approvals ADD COLUMN always TEXT NOT NULL DEFAULT ''`,
  // The names of the secrets a helper's request would use, as JSON.
  `ALTER TABLE subagent_approvals ADD COLUMN secrets TEXT NOT NULL DEFAULT ''`,
  // What a helper's own tool would ask: the method and the address.
  `ALTER TABLE subagent_approvals ADD COLUMN detail TEXT NOT NULL DEFAULT ''`,
  // The app's own id for a message, so one sent again after a lost answer is
  // recognised instead of being added twice.
  `ALTER TABLE messages ADD COLUMN client_id TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS messages_client ON messages(owner_sub, conversation_id, client_id) WHERE client_id IS NOT NULL`,
  // Set by a stop on any device: the chat's queue waits until somebody goes on.
  `ALTER TABLE conversations ADD COLUMN queue_paused INTEGER NOT NULL DEFAULT 0`,
  // Why a helper asks although it works in Auto.
  `ALTER TABLE subagent_approvals ADD COLUMN auto TEXT NOT NULL DEFAULT ''`,
  // When a provider was last asked for its models, and whether a person picked
  // them by hand: those are never replaced.
  `ALTER TABLE ai_connections ADD COLUMN models_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE ai_connections ADD COLUMN picked INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE chatgpt_accounts ADD COLUMN models_at INTEGER NOT NULL DEFAULT 0`,
  // The thinking level of a scheduled task; '' is the model's own.
  `ALTER TABLE schedules ADD COLUMN effort TEXT NOT NULL DEFAULT ''`,
  // The name of the entry in the system's key manager that has the key or the
  // tokens (keyStore.ts). What is still in the old columns is the newer one.
  `ALTER TABLE ai_connections ADD COLUMN key_ref TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE chatgpt_accounts ADD COLUMN key_ref TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE opencode_accounts ADD COLUMN key_ref TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE chatgpt_accounts ADD COLUMN renewing_at INTEGER NOT NULL DEFAULT 0`,
  // The last reply that went out without all SIR.md and AGENTS.md files of its folders.
  `ALTER TABLE conversations ADD COLUMN without_files TEXT NOT NULL DEFAULT ''`,
  // How often the naming model answered without a name for a chat, and how often it was asked.
  `ALTER TABLE conversations ADD COLUMN title_tries INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN title_asked INTEGER NOT NULL DEFAULT 0`,
  // Whether a scheduled task was given its name, or shows the beginning of its
  // prompt. Older tasks count as given, so no name is ever replaced.
  `ALTER TABLE schedules ADD COLUMN name_given INTEGER NOT NULL DEFAULT 1`,
  // When a chat came out of a file, and its id there. What is older than that
  // was written, spent and allowed somewhere else.
  `ALTER TABLE conversations ADD COLUMN imported_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN imported_from TEXT NOT NULL DEFAULT ''`,
  // How many files an imported reply changed where it was written.
  `ALTER TABLE messages ADD COLUMN files_changed INTEGER NOT NULL DEFAULT 0`,
  // How fast a reply was written, as JSON (speed.ts); '' when it was not measured.
  `ALTER TABLE message_usage ADD COLUMN speed TEXT NOT NULL DEFAULT ''`,
  // The model that judges goals; '' is the model of the chat.
  `ALTER TABLE user_settings ADD COLUMN goal_model TEXT NOT NULL DEFAULT ''`,
  // What the models of a connection can do, as JSON by id, when their list says
  // it only to the key (claudeModels.ts); '' for the others.
  `ALTER TABLE ai_connections ADD COLUMN details TEXT NOT NULL DEFAULT ''`,
  // Whether the model is told where the person is.
  `ALTER TABLE user_settings ADD COLUMN share_location INTEGER NOT NULL DEFAULT 1`,
  // When a queued prompt got its text, and when the person last chose a model or
  // an effort for the chat: what a prompt brings along stays with the chat
  // unless the person chose something later.
  `ALTER TABLE prompt_queue ADD COLUMN set_at INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE conversations ADD COLUMN model_at INTEGER NOT NULL DEFAULT 0`,
  // The question a running reply answers in new words, or again further down:
  // it goes into the chat with a reply that broke off (replyDrafts.ts).
  `ALTER TABLE reply_drafts ADD COLUMN asked TEXT NOT NULL DEFAULT ''`,
  // The replies of the day this database began to keep generations: those still
  // in a chat, those thrown away and those replaced. Once only, which the row
  // with no id notes.
  `INSERT OR IGNORE INTO generations (id, owner_sub, created_at, scheduled)
   SELECT id, owner_sub, at, scheduled FROM (
     SELECT m.id, m.owner_sub, m.created_at AS at, m.scheduled FROM messages m
       WHERE m.role = 'assistant' AND m.created_at >= ${TODAY} AND m.created_at >= ${chatBegan('m.conversation_id')}
     UNION ALL SELECT s.id, s.owner_sub, s.created_at, 0 FROM side_usage s
       WHERE s.kind = 'discarded' AND s.created_at >= ${TODAY} AND s.created_at >= ${chatBegan('s.conversation_id')}
     UNION ALL SELECT u.message_id, u.owner_sub, u.spent_at, 0 FROM message_usage u
       WHERE u.spent_at >= ${TODAY} AND u.spent_at >= ${chatBegan('u.conversation_id')}
   ) WHERE NOT EXISTS (SELECT 1 FROM generations WHERE id = '')`,
  `INSERT OR IGNORE INTO generations (id, owner_sub, created_at) VALUES ('', '', 0)`,
  // A fact's topic and a note's title, folded (shared/fold.ts): one of each per
  // person. NULL on a row that repeats another's, which is kept as it is.
  `ALTER TABLE user_facts ADD COLUMN topic_key TEXT`,
  `ALTER TABLE user_notes ADD COLUMN title_key TEXT`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_facts_topic_key ON user_facts(owner_sub, topic_key)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS user_notes_title_key ON user_notes(owner_sub, title_key)`,
  // The size at which a chat is compacted; 0 is the default. It took the place
  // of compact_tokens, where a chosen 64k and the old default looked the same.
  `ALTER TABLE user_settings ADD COLUMN compact_at INTEGER NOT NULL DEFAULT 0`,
  `UPDATE user_settings SET compact_at = compact_tokens, compact_tokens = 64000 WHERE compact_tokens <> 64000`,
  // The session of Claude Code that wrote an answer, and its last message there.
  `CREATE TABLE IF NOT EXISTS claude_turns (message_id TEXT PRIMARY KEY, owner_sub TEXT NOT NULL, conversation_id TEXT NOT NULL, session_id TEXT NOT NULL, uuid TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS claude_turns_session ON claude_turns(owner_sub, session_id)`,
  // Fast or persistent, and the most one persistent reply may cost, in dollars; 0 is no limit.
  `ALTER TABLE conversations ADD COLUMN model_mode TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE conversations ADD COLUMN cost_limit REAL NOT NULL DEFAULT 0`,
  // 'chat' for Chat mode; empty is Code, as every chat before it.
  `ALTER TABLE conversations ADD COLUMN kind TEXT NOT NULL DEFAULT ''`,
  // Persistent replies that work right now, as JSON (persistent.ts).
  `CREATE TABLE IF NOT EXISTS persistent_runs (reply_id TEXT PRIMARY KEY, owner_sub TEXT NOT NULL, conversation_id TEXT NOT NULL, model TEXT NOT NULL, boot TEXT NOT NULL, run TEXT NOT NULL)`,
]

/**
 * Gives every fact and note its folded name, unless a newer one holds it: after
 * the columns are added, and when the holder of a name is renamed or deleted.
 */
export async function keyMemory(db: D1Database, owner?: string): Promise<void> {
  for (const [table, column] of [['user_facts', 'topic'], ['user_notes', 'title']] as const) {
    const query = db.prepare(`SELECT id, ${column} AS name FROM ${table} WHERE ${column}_key IS NULL${owner ? ' AND owner_sub = ?' : ''} ORDER BY updated_at DESC, rowid DESC`)
    const rows = await (owner ? query.bind(owner) : query).all<{ id: string; name: string }>()
    const writes = (rows.results ?? []).map((row) => db.prepare(`UPDATE OR IGNORE ${table} SET ${column}_key = ? WHERE id = ?`).bind(fold(row.name), row.id))
    if (writes.length) await db.batch(writes)
  }
}

const ready = new WeakMap<D1Database, Promise<void>>()

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = (async () => {
      await db.batch(SCHEMA.map((sql) => db.prepare(sql)))
      for (const sql of MIGRATIONS) {
        try {
          await db.prepare(sql).run()
        } catch (error) {
          // Already there: this database was migrated before.
          if (!/duplicate column/i.test(String((error as Error)?.message ?? error))) throw error
        }
      }
      await keyMemory(db)
    })().catch((error) => {
      ready.delete(db)
      throw error
    })
    ready.set(db, pending)
  }
  return pending
}

export const requireDb: MiddlewareHandler<AppContext> = async (c, next) => {
  const db = c.env.DB
  if (!db) {
    return c.json({ error: 'database_missing', message: 'No database is attached yet. Add D1 storage named DB and redeploy.' }, 503)
  }
  await ensureSchema(db)
  c.set('db', db)
  await next()
}

/** The meta of a row that is the unfinished part of a reply, not a reply of its own. */
export const UNFINISHED_PART = '{"unfinished":true}'

export const id = () => crypto.randomUUID()
export const isClientId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export const now = () => Date.now()

type Row = Record<string, unknown>

export function mapConversation(r: Row): Conversation {
  const conversation: Conversation = {
    id: r.id as string,
    title: r.title as string,
    model: r.model as string,
    effort: isEffortLevel(r.effort) ? r.effort : '',
    modelMode: isModelMode(r.model_mode) ? r.model_mode : '',
    costLimit: isCostLimit(r.cost_limit) ? r.cost_limit : 0,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    projectId: (r.project_id as string | null | undefined) ?? null,
    workdir: typeof r.workdir === 'string' && r.workdir.trim() ? r.workdir.trim() : null,
    ...(r.kind === 'chat' ? { kind: 'chat' as const } : {}),
    pinned: Boolean(r.pinned),
    archived: Boolean(r.archived),
  }
  const tokens = Number(r.tokens ?? 0)
  const cost = Number(r.cost ?? 0)
  if (tokens > 0) conversation.tokens = tokens
  if (cost > 0) conversation.cost = cost
  // The app starts a reply in the mode chosen last, and an imported chat has its own.
  const importedAt = Number(r.imported_at ?? 0)
  if (importedAt > 0) conversation.importedAt = importedAt
  if (importedAt > 0 && isApprovalMode(r.approvals)) conversation.approvals = r.approvals
  return conversation
}

/** A message row, with `reasoning`/`tools` when the query joined message_meta. */
export function mapMessage(r: Row): Message {
  const message: Message = {
    id: r.id as string,
    conversationId: r.conversation_id as string,
    role: r.role as Message['role'],
    content: r.content as string,
    model: (r.model as string | null) ?? null,
    interrupted: Boolean(r.interrupted),
    ...(r.meta === UNFINISHED_PART ? { unfinished: true as const } : {}),
    ...(Number(r.aside ?? 0) === 1 ? { aside: true } : {}),
    ...(r.client_id ? { clientId: String(r.client_id) } : {}),
    ...(Number(r.files_changed ?? 0) > 0 ? { filesChanged: Number(r.files_changed) } : {}),
    createdAt: Number(r.created_at),
  }
  if (r.kind === 'task' || r.kind === 'message' || r.kind === 'goal') {
    message.kind = r.kind
    try {
      message.meta = JSON.parse(String(r.meta || '{}')) as Message['meta']
    } catch {
      /* the text still says what happened */
    }
  }
  if (typeof r.activity_steps === 'string' && r.activity_steps && r.activity_steps !== '[]') {
    try {
      const steps = JSON.parse(r.activity_steps) as ActivityStep[]
      if (Array.isArray(steps) && steps.length) {
        message.activity = steps
        const duration = Number(r.activity_duration ?? 0)
        if (duration > 0) message.durationMs = duration
      }
    } catch {
      /* unreadable metadata is left out, never breaking the message */
    }
  }
  if (typeof r.reasoning === 'string' && r.reasoning) {
    // Stored as a JSON array of thoughts. Older rows hold one plain string.
    if (r.reasoning.startsWith('[')) {
      try {
        const parts = JSON.parse(r.reasoning) as unknown
        if (Array.isArray(parts)) {
          const texts = parts.filter((part): part is string => typeof part === 'string' && part.length > 0)
          if (texts.length) message.reasoning = texts
        }
      } catch {
        /* unreadable metadata is left out, never breaking the message */
      }
    } else {
      message.reasoning = [r.reasoning]
    }
  }
  if (typeof r.tools === 'string' && r.tools && r.tools !== '[]') {
    try {
      const tools = JSON.parse(r.tools) as ToolCall[]
      if (Array.isArray(tools) && tools.length) message.tools = tools
    } catch {
      /* unreadable metadata is left out, never breaking the message */
    }
  }
  // What the reply spent, when the query joined message_usage.
  const promptTokens = Number(r.usage_prompt ?? 0)
  const completionTokens = Number(r.usage_completion ?? 0)
  if (typeof r.usage_prompt === 'number' && (promptTokens > 0 || completionTokens > 0)) {
    const cached = Number(r.usage_cached ?? 0)
    const cacheWrite = Number(r.usage_cache_write ?? 0)
    const reasoning = Number(r.usage_reasoning ?? 0)
    message.usage = {
      prompt: promptTokens,
      completion: completionTokens,
      ...(cached > 0 ? { cached } : {}),
      ...(cacheWrite > 0 ? { cacheWrite } : {}),
      ...(reasoning > 0 ? { reasoning } : {}),
    }
    const cost = Number(r.usage_cost ?? 0)
    if (cost > 0) message.cost = cost
  }
  const speed = readSpeed(r.usage_speed)
  if (speed) message.speed = speed
  return message
}

/** Lets a row of a reply in only while its message is there: the chat may have been deleted before the reply ended. */
const WHILE_KEPT = `WHERE EXISTS (SELECT 1 FROM messages WHERE id = ? AND owner_sub = ?)`

/**
 * Records the reply's working timeline: what the model thought, which tools it
 * used and how long it all took. A reply that answered straight away has no
 * steps and stores nothing.
 */
export async function saveActivity(db: D1Database, owner: string, messageId: string, steps: ActivityStep[], durationMs: number): Promise<void> {
  if (!steps.length) return
  const reasoning = steps.filter((step) => step.kind === 'thought').map((step) => step.text)
  const tools = steps.filter((step) => step.kind === 'tool').map((step) => step.tool)
  await db.batch([
    db
      .prepare(
        `INSERT INTO message_meta (message_id, owner_sub, reasoning, tools) SELECT ?, ?, ?, ? ${WHILE_KEPT}
         ON CONFLICT(message_id) DO UPDATE SET reasoning = excluded.reasoning, tools = excluded.tools`,
      )
      .bind(messageId, owner, JSON.stringify(reasoning), JSON.stringify(tools), messageId, owner),
    db
      .prepare(
        `INSERT INTO message_activity (message_id, owner_sub, steps, duration_ms) SELECT ?, ?, ?, ? ${WHILE_KEPT}
         ON CONFLICT(message_id) DO UPDATE SET steps = excluded.steps, duration_ms = excluded.duration_ms`,
      )
      .bind(messageId, owner, JSON.stringify(steps), durationMs, messageId, owner),
  ])
}

/**
 * How a reply spent its tokens: its tools, each request the API reported, how many were
 * stopped before it did, its effort, what started it and how fast it was written.
 */
export type ReplyWork = { calls: number; tokens: number; requests?: TokenUsage[]; unknown?: number; effort?: string; source?: string; speed?: ReplySpeed }

/**
 * Records what a reply spent, and adds it to the conversation's running total.
 * A reply the API did not report usage for is recorded only for its times.
 */
export async function saveUsage(
  db: D1Database,
  owner: string,
  messageId: string,
  model: string,
  usage: TokenUsage,
  cost: number,
  work: ReplyWork = { calls: 0, tokens: 0 },
): Promise<void> {
  if (usage.prompt <= 0 && usage.completion <= 0 && !work.speed?.requests && !work.unknown) return
  const cached = usage.cached ?? 0
  const cacheWrite = usage.cacheWrite ?? 0
  const reasoning = usage.reasoning ?? 0
  const requests = work.requests ?? []
  const peak = requests.reduce((most, request) => Math.max(most, request.prompt), 0)
  await db.batch([
    // First, while the row still holds the earlier save: a stopped reply saves
    // twice, and only what is new belongs in the chat's total.
    db
      .prepare(
        `UPDATE conversations SET
           tokens = tokens + ?1 - COALESCE((SELECT prompt_tokens + completion_tokens FROM message_usage WHERE message_id = ?3), 0),
           cost = cost + ?2 - COALESCE((SELECT cost FROM message_usage WHERE message_id = ?3), 0)
         WHERE owner_sub = ?4 AND id = (SELECT conversation_id FROM messages WHERE id = ?3 AND owner_sub = ?4)`,
      )
      .bind(usage.prompt + usage.completion, cost, messageId, owner),
    db
      .prepare(
        `INSERT INTO message_usage (message_id, owner_sub, model, prompt_tokens, completion_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, tool_calls, tool_tokens, cost,
           requests, first_prompt, first_cached, peak_prompt, effort, source, speed)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ${WHILE_KEPT}
         ON CONFLICT(message_id) DO UPDATE SET prompt_tokens = excluded.prompt_tokens, completion_tokens = excluded.completion_tokens,
           cached_tokens = excluded.cached_tokens, cache_write_tokens = excluded.cache_write_tokens,
           reasoning_tokens = excluded.reasoning_tokens, tool_calls = excluded.tool_calls,
           tool_tokens = excluded.tool_tokens, cost = excluded.cost, requests = excluded.requests, first_prompt = excluded.first_prompt,
           first_cached = excluded.first_cached, peak_prompt = excluded.peak_prompt, effort = excluded.effort, source = excluded.source, speed = excluded.speed`,
      )
      .bind(messageId, owner, model, usage.prompt, usage.completion, cached, cacheWrite, reasoning, work.calls, work.tokens, cost, requests.length + (work.unknown ?? 0), requests[0]?.prompt ?? 0, requests[0]?.cached ?? 0, peak, work.effort ?? '', work.source ?? '', work.speed?.requests ? JSON.stringify(work.speed) : '', messageId, owner),
  ])
}

/** Midnight UTC that started the current day, and the next one. */
export function utcDay(at = now()): { start: number; end: number } {
  const start = new Date(at)
  start.setUTCHours(0, 0, 0, 0)
  return { start: start.getTime(), end: start.getTime() + 86_400_000 }
}

/** Counts a reply toward its day; goes in with the reply's row. */
export const countReply = (db: D1Database, owner: string, replyId: string, at: number, scheduled: boolean) =>
  db.prepare(`INSERT INTO generations (id, owner_sub, created_at, scheduled) VALUES (?, ?, ?, ?)`).bind(replyId, owner, at, scheduled ? 1 : 0)

/** Takes a reply back out of the count: nothing was generated. */
export const uncountReply = (db: D1Database, owner: string, replyId: string) => db.prepare(`DELETE FROM generations WHERE owner_sub = ? AND id = ?`).bind(owner, replyId)

const generatedToday = async (db: D1Database, owner: string, only = '') =>
  Number((await db.prepare(`SELECT COUNT(*) AS n FROM generations WHERE owner_sub = ? AND created_at >= ?${only}`).bind(owner, utcDay().start).first<{ n: number }>())?.n ?? 0)

/**
 * Replies generated today, including ones still streaming and ones the user
 * stopped: each one spent API credits, also one that left nothing to keep in
 * the chat. Regenerating counts; a request the API refused does not. Copying,
 * importing and deleting chats change nothing.
 */
export const repliesToday = (db: D1Database, owner: string): Promise<number> => generatedToday(db, owner)

/** How many a day may have, or null for a guest in the phone: only their own provider is asked there. */
export const dailyReplies = (env: Pick<Env, 'CLOUD'>): number | null => (env.CLOUD?.phone ? null : DAILY_MESSAGE_LIMIT)

/** Today's replies that scheduled tasks started, directly or through a chat of theirs. */
export const scheduledRepliesToday = (db: D1Database, owner: string): Promise<number> => generatedToday(db, owner, ' AND scheduled = 1')
