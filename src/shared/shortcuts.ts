// The keyboard shortcuts, for Settings and for the agent's guide to the app.

export const SHOT_LABEL = 'Screenshot the active app'

export const SHORTCUT_GROUPS: { name: string; items: { keys: string[]; label: string; description?: string }[] }[] = [
  {
    name: 'Global',
    items: [
      {
        keys: ['Alt', 'P'],
        label: SHOT_LABEL,
        description: 'Captures only that application window and adds it to the composer. Control + Option + P on a Mac. Change it or turn it off in Settings, Shortcuts.',
      },
    ],
  },
  {
    name: 'App',
    items: [
      { keys: ['Ctrl', 'K'], label: 'Search everything', description: 'Chats and their messages, artifacts, projects, plugins, models and settings.' },
      { keys: ['Ctrl', 'L'], label: 'Focus the message box', description: 'Jumps back to the composer from anywhere in a chat.' },
      { keys: ['Ctrl', 'Shift', 'O'], label: 'New chat', description: 'Starts a fresh conversation.' },
      { keys: ['Ctrl', 'Shift', 'B'], label: 'Show or hide the right sidebar', description: 'Toggles the apps panel beside the chat.' },
      { keys: ['Ctrl', ','], label: 'Open Settings' },
    ],
  },
  {
    name: 'Chat',
    items: [
      { keys: ['Enter'], label: 'Send message' },
      { keys: ['Shift', 'Enter'], label: 'New line' },
      { keys: ['Ctrl', 'Enter'], label: 'Steer the running reply', description: 'Adds your message to the reply in progress instead of queueing it.' },
      { keys: ['Esc'], label: 'Stop the reply', description: 'Twice clears the message box or, when it is empty, edits your last message.' },
      { keys: ['↑'], label: 'Recall earlier messages', description: 'In an empty message box.' },
      { keys: ['Ctrl', 'B'], label: 'Move to background', description: 'The newest running tool keeps going on its own and the agent carries on. Cmd + B on a Mac.' },
      { keys: ['Shift', 'Tab'], label: 'Change mode', description: 'In the message box: ask before risky tools, run without asking, or plan. Also /ask, /auto and /plan.' },
    ],
  },
  {
    name: 'Browser',
    items: [
      {
        keys: ['Ctrl', 'Shift', 'C'],
        label: 'Pick an element to comment on',
        description: 'Works in the Browser and in page previews.',
      },
    ],
  },
]
