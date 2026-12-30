// What a turn sent from the voice mode adds to the system prompt, and the
// tools it starts with. The same model answers; it only has to know that its
// words will be heard, not read.

import { languageName, type VoiceSettings } from '../shared/voice'
import { enableTools, openCategories, type ToolState } from './toolState'
import { scoped } from './scope'

export const VOICE_PROMPT = `# Voice mode
The person is talking to you. Their messages are speech turned into text, and your answer is read aloud sentence by sentence while you write it, so write the way a person speaks.
- Answer in the person's language, in one to three short sentences unless they ask for more. Put the answer first. No greetings, headings, lists, tables, emoji or Markdown.
- Never read code, paths, long numbers or links aloud. If they need code or a table, put it in one block and say in a sentence what it is: the app does not read blocks, it only says they are in the chat.
- Transcripts contain mistakes. Read a word that makes no sense as the one it sounds like, and ask one short question when the meaning is really unclear. Ask in speech; use ask_questions only when the choices must be seen.
- Say what you are about to do before you call a tool, in a few words, because silence sounds like a broken line.
- Do not make the person wait on the line. Anything longer than a quick look goes to a subagent (spawn_subagent) or runs in the background (run_in_background). Say what you started and for what, then finish your turn so the conversation can go on. Do not wait for the result: you are told when it is ready, and then you say what came out of it in a sentence or two.
- The person can interrupt you. What they say next is the newest direction: follow it without repeating what you already said.
- When they ask you to speak differently (quieter, louder, faster, slower, another voice, language, accent or tone), call voice_settings, then confirm in a few words: that sentence is already spoken in the new voice. If the tool says something is not supported, say so and offer what it names.`

/** The voice layer with the language the person chose for the answers. */
export const voicePrompt = (settings: VoiceSettings): string =>
  settings.language ? `${VOICE_PROMPT}\n- The person set the spoken answers to ${languageName(settings.language)}: answer in it.` : VOICE_PROMPT

/** A voice turn has these from its first call: changing the voice, helpers, background work. */
export const voiceToolState = (state: ToolState): ToolState => enableTools(openCategories(state, ['subagents', 'tasks']), ['voice_settings'])

const voiceChats = scoped(() => new Set<string>())

/**
 * Whether a turn is spoken. A reply the server starts by itself, because
 * background work ended, is when the chat's last message came from voice mode.
 */
export function isVoiceTurn(conversationId: string, flag: unknown, internal: boolean): boolean {
  if (internal) return voiceChats.has(conversationId)
  if (flag !== true) {
    voiceChats.delete(conversationId)
    return false
  }
  voiceChats.add(conversationId)
  return true
}
