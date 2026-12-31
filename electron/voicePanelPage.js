// Draws the small voice panel from what the app says about the conversation.

const at = (id) => document.getElementById(id)

function name(button, text, pressed) {
  button.title = text
  button.setAttribute('aria-label', text)
  button.setAttribute('aria-pressed', String(pressed))
}

function draw(voice) {
  if (!voice) return
  document.documentElement.dataset.theme = voice.dark ? 'dark' : 'light'
  document.body.dataset.tone = voice.tone
  if (at('label').textContent !== voice.label) at('label').textContent = voice.label
  at('title').textContent = voice.title
  at('talk').hidden = !voice.canTalk
  at('mute').hidden = !voice.canMute
  name(at('mute'), voice.muted ? 'Unmute the microphone' : 'Mute the microphone', voice.muted)
  name(at('quiet'), voice.quiet ? 'Hear Sir Code again' : 'Silence Sir Code', voice.quiet)
}

for (const button of document.querySelectorAll('button')) button.addEventListener('click', () => void window.voicePanel.do(button.dataset.do))
window.voicePanel.onState(draw)
void window.voicePanel.state().then(draw)
