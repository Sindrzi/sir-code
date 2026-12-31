# Changelog

What is new in each version. The part under a version's heading becomes the notes
of its release on GitHub, and "What is new" in Settings, Updates.

To release: raise `version` in package.json, write its part here, and merge into
main. GitHub Actions builds the installers and publishes them.

## 1.0.0-alpha

The first published version, 1.0 alpha.

- Made to be installed: there is an installer for Windows (.exe and .msi). Sir Code no longer needs its source folder, bun or a terminal window.
- Chats of a copy that ran from its source folder can be brought in at the first start.
- Updates: automatic, or when you choose, in Settings, Updates.
- Uninstalling asks what to keep.
- The bar at the top of the window is Sir Code's own, in the colours of the theme you use.
- Sir Code has its own icon, and the installer asks about a shortcut on the desktop.
- Each chat keeps its own thinking effort. Chats and subagents that the agent starts run at the effort you asked for, and show it.
