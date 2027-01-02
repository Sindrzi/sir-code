# Changelog

What is new in each version. The part under a version's heading becomes the notes
of its release on GitHub, and "What is new" in Settings, Updates.

To release: raise `version` in package.json, write its part here, and merge into
main. GitHub Actions builds the installers and publishes them.

## Next

- A guest on the phone: no account and no computer. Choose "Continue as a guest", add the key of your AI provider or sign in with OpenCode, and Sir Code works in the phone itself: chats, projects, memory, web search, pictures, documents, spreadsheets, PDFs, charts, web pages and short Python programs. Chats and keys stay on the phone and nothing goes to us; what you write goes only to your provider. There is no copy elsewhere, so export what matters to you. The app's limit of replies a day does not apply there. A reply can pause while the app is in the background, and goes on when you open it. Web search needs no key; your own Google, Brave or Exa key can be added in Settings, Search.
- With an account the phone also works without a computer, in the cloud. Sign in on it, add the key of your AI provider, and Sir Code answers from the cloud: questions, web search, pictures, reading text in pictures, documents, spreadsheets, PDFs, charts and web pages. Short Python programs run on the phone itself, closed off from the internet, from your other files and from your keys. A reply goes on for two minutes after you leave the app, and then when you open it again. Settings, "Where it works", changes between the phone itself, the cloud and your computer. There are no commands and no projects with code there yet. A guest who signs in can bring the chats along: a copy goes into the account, with pictures, files and projects. It needs an account, and accounts are not open in this build yet.
- Guest or account: the first start asks. A guest works as before, with the chats only on this computer. With an account, by Google, Apple or a code sent by e-mail, the chats are in the cloud and the same on every computer you sign in on. You can make one later in Settings, Account, sign devices out there, and delete it with all it holds. Accounts are not open in this build yet.
- Sync without an account, in Settings, Sync: over Wi-Fi between your computers, or through a cloud of your own, which is a folder of Google Drive, OneDrive, iCloud or Dropbox, Nextcloud, or S3 storage. Everything is encrypted before it leaves. Keys, secrets and project files stay on each computer.
- The profile needs a name; the other questions can still be skipped.
- Chat or Code: a new chat starts as one of the two, chosen above its first message. Chat is for questions, research, files, documents and pictures: it has no commands and no control of the computer, and reaches only the files of that chat, so it asks less. Code works in your folder as before. What you chose last is kept for the next chat.
- Claude Agent: your own Claude Code on this computer writes the replies of a chat, with your Claude account. Its steps show on the usual cards, and Sir Code asks before its tools and keeps to your rules, also where Claude Code's own settings would allow them. It is off in this build while Anthropic's permission is open.
- From the same place you can start a session in Claude's cloud and write to it from the chat. Its answers are on Claude's page for now; "Open in Claude" leads there.
- Compacting is done by the chat's own model, at the end of the conversation it is in: it knows best what it did, and most of that request is already in the provider's cache. It gets thorough instructions on what to keep.
- It happens before the model's window is full, also in the middle of a long reply and in helpers, so no work is cut off. A line above the answer says so. A request the model still refuses as too long is compacted and sent again.
- `/compact` takes a note: `/compact keep the file layout and the architecture`.
- Chats are compacted at 256k tokens instead of 64k, or before the model's window is full if that is smaller. A size you chose stays. Settings, Personalization.
- The agent searches the history better: only your prompts, whole days from one date to another, one project, all words at once, and the work it did with tools.
- When a tool looks at a picture, a film or a sound, or makes one, its card shows the thing itself instead of the path.
- The agent can wait for something to happen and is woken in the same chat when it does: a new line in a log, a file that appears, changes or is deleted, a command's answer, or a state of a connected app, such as Play mode ending in Roblox Studio. Waiting uses no tokens.
- An attached picture, video or sound shows its dimensions and length, and its preview also the day it was taken or last changed. The agent is told the same, and gets it for any file with file_info. Attached copies keep the date of the original. The place a photo was taken is not read.
- The screenshot shortcut works on Windows, macOS and Linux (X11 and Wayland), and you can change it or turn it off: click it in Settings, Shortcuts. It is Alt + P, or Control + Option + P on a Mac. Settings says when another program has it. macOS asks once to allow recording the screen; on Wayland the desktop may ask which window. `--screenshot` starts it from a command.
- Sir Code installs on macOS (`.dmg`, for Macs with an M1 chip or later) and on Linux (`.AppImage`, or `.deb` for Ubuntu and Debian). It updates itself there as on Windows; for the `.deb` the system asks for your password. The app has no paid Apple certificate, so at the first start on a Mac press "Open Anyway" in System Settings, Privacy & Security.
- The `.deb` brings `pkexec`, with which Linux asks for your password when the app updates or is removed.
- On a Mac and on Linux you uninstall it in Settings, Data, and choose what stays on the computer: chats, settings, keys, models.
- Fast: the same model answers sooner for more money. The switch is at the thinking effort slider, with the price, how much faster it is said to be, and the speed of your own replies with it and without. For OpenAI models with an API key or the ChatGPT sign-in, for Claude Opus 5.5 and Fable 5.2 with an Anthropic key, for both through OpenRouter, and in Claude Agent. The speed panel of a reply shows how much more it cost. Also `/fast`.
- Persistent mode for GPT-6.3 Astra with an OpenAI API key: one task for up to 24 hours. It asks before it is turned on, and you can set the highest cost of a reply. The work goes on when the connection is lost or Sir Code is closed, and you see the time left, the tokens and the cost. Also `/persistent`.
- Started from the Dock or a menu, the agent finds the same programs as in your terminal, such as node from Homebrew or nvm.
- The phone app shows the icons of connectors and skills; they were missing from it.

## 1.1.0-beta

- Closing the window no longer quits Sir Code. It stays by the clock, and chats, scheduled tasks, the phone and a voice conversation go on. The icon shows when a chat works or waits for you, and its menu opens, stops and quits. To have it as before: Settings, General.
- A small panel in the corner of the screen during a voice conversation while the window is closed or minimised: who talks, mute yourself, silence Sir Code, hang up.
- With the window closed, a short command can be allowed or denied on the notification itself, and other questions wait for you as long as it takes.
- Sir Code can start with the computer. Off unless you turn it on.
- Quitting while a chat still works asks first.

Fixes from a review of the whole app:

- Answers: a new answer or an edited question replaces the old one only when it is there, and a message sent into a running reply is no longer lost.
- Notes and memory: a note that could not be read is never saved over, and one changed elsewhere in the meantime is not overwritten.
- Search finds words whatever their capitals, in every language: "ŁÓDŹ" and "łódź" are the same.
- Schedules: dates and repeats that cannot happen are refused, and a changed task keeps its run time right.
- Chats: long lists, archived chats and projects show the right numbers, and deleting a chat also removes what belonged to it.
- Exported chats keep all their files, also large ones.
- Helpers: a message sent just as a helper finishes is always answered.
- An answer that breaks off is shown as interrupted, not as finished.
- Moving a file can no longer destroy what it replaces when the move fails, and downloads are saved whole or not at all.
- Pages shown as a preview reach only the files of their own project, without hidden ones such as .env.
- Sir Code starts only with its own server, and says what is wrong when it cannot start.
- Closing a terminal on macOS and Linux also ends the command that runs in it.

## 1.0.0-alpha

The first published version, 1.0 alpha.

- Made to be installed: there is an installer for Windows (.exe and .msi). Sir Code no longer needs its source folder, bun or a terminal window.
- Chats of a copy that ran from its source folder can be brought in at the first start.
- Updates: automatic, or when you choose, in Settings, Updates.
- Uninstalling asks what to keep.
- The bar at the top of the window is Sir Code's own, in the colours of the theme you use.
- Sir Code has its own icon, and the installer asks about a shortcut on the desktop.
- Each chat keeps its own thinking effort. Chats and subagents that the agent starts run at the effort you asked for, and show it.
