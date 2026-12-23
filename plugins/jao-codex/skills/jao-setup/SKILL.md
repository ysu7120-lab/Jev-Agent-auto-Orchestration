---
name: jao-setup
description: Set up, check, update or remove the `jao-codex` command of the JAO plugin. Use when the user says "JAO 설정", "jao setup", "jao-codex 설치/제거", or asks why JAO routing is not happening.
---

JAO changes the main model per turn from outside Codex, so it needs a command of its own: `jao-codex`. This skill creates it. The script is `scripts/setup.mjs`, two folders above this file.

1. Run `node "<plugin root>/scripts/setup.mjs"`. It writes outside the workspace (the npm global folder and `~/.codex/jao`), so ask for approval when the sandbox requires it.
2. Relay its output to the user as is, including what is still missing.
3. Remove: run the same script with `--remove`.

Never ask the user to paste an API key into the chat and never write one yourself: tell them which file to put it in. Routing starts only in a session opened with `jao-codex`, not in this one.
