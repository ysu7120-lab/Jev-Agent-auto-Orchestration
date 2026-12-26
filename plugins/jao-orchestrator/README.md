# jao-orchestrator

## TL;DR

- Claude Code mod that routes every request by **intent**, not by model name. It is the reference implementation of the [JAO standard](../../spec/JAO-SPEC.md) at conformance level L2, Korean-first with an English question set.
- TypeSafe's Jev decision model answers six questions about each prompt (kind of work, reasoning depth, reading load, risk, prose vs code, topic continuity), then decides **where** it runs (main loop, roster subagent, background subagent, new session), **on which model tier** and **at what effort**.
- Heavy and off-topic work goes to cheaper subagents, what comes back is capped at 15 lines, and the main model moves down only on light turns (never on a deep turn, never upwards; `routeMainModel: false` keeps it fixed).
- Everything fails open: a classifier error, a timeout or low confidence leaves the request untouched.
- Only a TypeSafe key is required (`typesafeApiKey`); without it the built-in classifier only suggests and raises.

## What it does

| Hook | Effect | Switch |
|---|---|---|
| `prompt.submit` | Classifies the prompt and attaches a hidden `[JAO]` hint (delegate, confirm a risky action, or suggest a new session) | `injectHints` |
| `turn.step` | Sets the main loop's effort for the turn (down on light or delegation turns, up on deep ones) | `routeMainEffort` |
| `tool.call` (Agent) | Remembers the decision's model for a `jao-orchestrator:*` roster agent. The call's input is never rewritten (auto mode refuses a call whose input a hook changed) | `routeSubagents` |
| `agent.spawn` | Sets the roster agent's model. Any other agent (built-in, your own, another plugin's) keeps its own model and effort (D-016) | `routeSubagents`, `enforceRoster` |
| `ui.render` | Band above the prompt with the last decision in plain words; a note under each Agent call's row | `showBand` |
| `/jao` | `status` · `on` · `off` · `last` · `stats` · `band` | — |

**Modes** (`mode`)

| Mode | Behavior |
|---|---|
| `active` | Applies decisions |
| `shadow` | Classifies, logs and records every decision, changes nothing (measure before trusting) |
| `off` | Does nothing |

**Safeguards:** after `breakerLimit` consecutive classifier failures the router stops calling it for the session (`/jao on` resets); only roster agents are routed, and a resumed agent keeps its model.

**Roster agents** (the policy's `roles` map defines the set; `roleWhen` picks a role)

| Agent | Model / effort | Role and limits |
|---|---|---|
| `scout` | haiku / low | Read-only exploration; may not write files |
| `worker` | sonnet / medium | Implementation and edits |
| `expert` | opus / high | Deep analysis; may create new files (analysis artifacts), never change existing ones |
| `writer` | sonnet / medium | Korean writing; no shell |

All roster agents inherit MCP connector tools and are told never to send, post or order through a connector (D-007, D-009). The `jao-protocol` skill teaches the main model the delegation brief and hand-back protocol.

## Install

1. In a Claude Code terminal session:
   ```
   /plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
   ```
2. Or from a shell:
   ```
   claude plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
   ```
3. Or in the desktop app: **+** next to the prompt box → **Plugins** → **Add marketplace** with `ysu7120-lab/Jev-Agent-auto-orchestration` → **Add plugin**.

Development: `claude --plugin-dir plugins/jao-orchestrator`, or put the absolute path in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json` for the desktop app. Needs Claude Code 2.1.330 or later.

## Configure

Options live under `pluginConfigs.<plugin id>.options` in `~/.claude/settings.json`; the plugin id is `jao-orchestrator@jao` when installed from this marketplace, `jao-orchestrator` with `--plugin-dir`.

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "options": {
        "typesafeApiKey": "<your key from console.typesafe.ai>",
        "locale": "ko",
        "contextWindow": 4
      }
    }
  }
}
```

### Classifier and mode

| Option | Default | Description |
|---|---|---|
| `typesafeApiKey` | — | Key for api.typesafe.ai (sensitive); the plugin reads no environment variable for it |
| `provider` | `auto` | `auto` · `typesafe` · `builtin` |
| `typesafeBaseUrl` / `typesafeModel` | api.typesafe.ai / `jev-1.14.0` | Jev-compatible endpoint and model id, pinned to the release the thresholds were tuned on (`jev-latest` moves) |
| `classifySamples` | `3` | Jev calls per classification, in parallel, averaged (spec §3.1); `1` = single call |
| `mode` | `active` | `active` · `shadow` · `off` |
| `recordStats` | `false` | Append a decision log (labels, numbers, hashes only) to `ledgerPath` or `stats.jsonl` in the plugin's data folder (`~/.claude/plugins/data/…`) |
| `ledgerPath` | — | Log file override |
| `breakerLimit` | `3` | Consecutive failures before passthrough for the session |
| `locale` | `ko` | Question set and hint language (`ko` or `en`) |
| `contextWindow` | `4` | Previous user requests sent for topic continuity (0 = only the prompt leaves) |
| `minKindConfidence` | `0.5` | Below this the request is left alone |
| `holdLowerMainModel` | `false` | On: after a lower-model turn, a turn that is neither deep nor risky stays on the lower model |
| `keepMainCache` | `true` | D-030: after five requests in a row on a lower model, the next one runs on your model so its prompt cache stays within the API's lookback (at most twice per absence; no extra request) |
| `raiseEffortOnlyDeep` | `true` | Raise above the session's effort only for deep or risky turns (the key-less built-in classifier is exempt) |
| `minRouteProbability` | `0.6` | An uncertain kind is still decided when the kinds sharing one route reach this probability; `0` turns it off |
| `timeoutMs` | `1200` | Classification latency budget |
| `approvalContext` | `true` | D-011: on a short approval ("go ahead") send the assistant's last message tail as `state.offer` |

### Models and effort

| Option | Default | Description |
|---|---|---|
| `fastModel` / `balancedModel` / `deepModel` / `apexModel` | haiku / sonnet / opus / fable | Tier → model alias or id |
| `apexEnabled` | `false` | Let depth ≥ 2.5 reach the apex tier (may bill extra-usage credit on subscriptions) |
| `routeMainEffort` | `true` | Adjust the main loop's effort |
| `routeMainModel` | `true` | Change the main model on inline turns (on since 0.8.0, D-001 revised; `false` restores the old behavior) |
| `routeMainModelGuard` | `true` | D-013: never switch down on a deep turn |
| `routeMainModelUp` | `true` | D-025: a turn decided to need a tier above the session's model runs on that tier's model (haiku session + analysis → opus), then returns. Off: the guard never raises |
| `stickyMainModel` | `true` | D-015: an undecided turn keeps the previous turn's lower model (never below sonnet, only while depth < `stickyMaxDepth`) |
| `stickyMaxDepth` | `1.0` | Depth ceiling for `stickyMainModel` |
| `proseEffortCap` | `off` | D-026: `high` keeps an analyze/plan turn whose product is prose from being raised to xhigh when its depth score does not call for it (in practice, plan turns with an unsure depth). Deep (depth ≥ 2.5) and risky turns are exempt, and a session already above the cap is not lowered |
| `delegateEffort` | `medium` | D-011: main loop's effort on delegate/background turns (`low` · `medium` · `high` · `xhigh`) |

### Delegation and hints

| Option | Default | Description |
|---|---|---|
| `routeSubagents` | `true` | Set the decision's model on roster agents at spawn; other agents are left alone |
| `enforceRoster` | `true` | Override a model the main model chose for a roster agent (effort is not changed) |
| `delegateHeavyOnly` | `true` | D-012 (on since 0.8.0): a kind's own delegate/background placement holds only when the request is heavy |
| `injectHints` | `true` | Attach the hidden routing hint |
| `hintInline` | `false` | Also hint on inline turns |
| `relayHandback` | `false` | D-011: relay a compliant handback (≤ 15 lines) verbatim under a one-line lead-in |

### Sessions another session started (D-024)

| Option | Default | Description |
|---|---|---|
| `routeChildSessions` | `false` | Route a `claude` run that was started from inside another Claude Code session (its shell or a command hook). Off: JAO stands down there — nothing is classified, hinted or changed, no session is opened, the roster agents are not offered and the protocol skill reads as one line — so the model the launcher gave stays. A harness that launches sessions to measure JAO sets this to `true` |
| `keepLaunchedModel` | `true` | In a session another session opened through the app's session tool, the brief is not classified and the main model and effort are never changed. Requests typed there still get delegation hints. A session JAO's own `autoNewSession` opened is routed as usual |
| `restoreMainModel` | `true` | D-025: a session resumed without `--model` starts on its last turn's model; if JAO had switched that turn, the session runs on its own model again (said once; pick it with `/model` to fix what the screen shows) |

### Optional extensions (all off by default)

Three features beyond routing, each its own switch (D-018 – D-020). They use the same Jev key and endpoint as the router, and each needs a TypeSafe key: the built-in classifier cannot answer their questions.

| Option | Default | Description |
|---|---|---|
| `renderEnabled` | `false` | `/jao render [md\|html\|json] [n]`: the n-th latest answer is cut into blocks by a parser, Jev picks a catalog component for each block that has a real alternative (callout, steps, key-value table, list), a renderer lays it out as markdown, a self-contained HTML file, or a json-render-style spec |
| `renderMinConfidence` · `renderMaxBlocks` · `renderDir` | `0.5` · `24` · — | Confidence bar for a pick, blocks asked per answer, folder for the HTML file (default `render/` in the plugin's data folder) |
| `backendEnabled` | `false` | Registers the `jao_backend_scaffold` tool and `/jao backend`: the model writes a JSON *decision spec* (Jev questions + routing rules), the plugin validates it against a catalog and generates a dependency-free Node service with tests |
| `compactWithJev` | `false` | When the conversation is compacted (`/compact` or the automatic threshold) every tool call and result is scored by Jev; stale ones are dropped or cut to their head, everything kept stays verbatim. Falls back to the engine's summary on any failure or when too little is saved |
| `compactKeepThreshold` · `compactPreserveRecent` · `compactMinReduction` | `0.5` · `6` · `0.25` | Keep bar · newest messages never touched · smallest saving worth applying |
| `compactMaxStateTokens` · `compactMaxRequestTokens` · `compactTruncateHead` | `25000` · `30000` · `300` | Size the conversation is shrunk to for Jev · size of one request · characters kept of a cut result |
| `compactByTopic` | `false` | D-022. Topic compaction: the conversation is split into segments (one per request you typed, with the assistant's work on it) and Jev judges each one: is it a side question from a different field than the session's work (lunch, weather, stock prices in a coding session)? Those leave the conversation — your prompt stays, the assistant's replies and tool calls become one stub that says how much was left out and where the original is. Other tasks, files, general questions and decisions in the same field are kept. Runs on every compaction (`/compact`, the engine's threshold); with `compactWithJev` also on, the tool-call pass runs on what remains |
| `topicDropThreshold` · `topicKeepRecentSegments` | `0.8` · `2` | A segment is dropped only when Jev's probability that it is off the session's field reaches the first; the newest N segments are never touched |
| `topicArchive` · `topicArchiveDir` | `true` · — | Save each dropped segment whole to `topics/<time>/sN.md` in the plugin's data folder (`~/.claude/plugins/data/…`) (a segment that cannot be saved is kept); off drops without a copy |
| `topicArchiveKeep` | `20` | How many topic compactions that saved originals are kept, counted across all sessions (the archive folder is shared); older compaction folders are removed after such a compaction (only the `<time>/sN.md` files the archive wrote). `0` keeps everything |
| `autoNewSession` | `false` | D-023. Instead of suggesting a new session, open one: a substantial request (build, analyze, research, plan) on another subject starts a session with the request as its task, and the request is **not** added to this conversation. Uses the desktop app's session tool; where there is none, or it refuses, the request stays here with the usual suggestion |
| `autoNewSessionBelow` · `autoNewSessionMax` | `0.15` · `3` | Open only when the continuity score is under this (the suggestion's own bar is 0.3; at 0.15 none of 568 real prompts was wrongly moved) · most sessions opened from one conversation |
| `extensionTimeoutMs` | `8000` | Latency budget of `/jao render`'s request (compaction waits 3×) |

**Render.** Jev cannot write text, so it never does: it only chooses *how* a block is shown, and the block's own words are copied by the parser. A spec is `{ root, elements }` with components from a fixed catalog (`Page` `Heading` `Text` `List` `Steps` `Table` `KeyValue` `Code` `Callout` `Divider`); anything else is refused, and both renderers escape every value and emit no link, image or script. A failed Jev call leaves each block in the markup it came in.

**Backend.** The model is constrained to a vocabulary of decision patterns from TypeSafe's pattern guide: a cheap `noul` screen first (`stage` 1) so the expensive questions (`stage` 2) are only paid for when a step that is reached needs them, confidence-gated routing (`confidenceBelow`), thresholds (`gte`/`lt`), choice matching (`is`/`in`). `/jao backend` prints the format, `/jao backend example` a full spec, `/jao backend new <dir> [spec.json]` generates by hand. The tool writes only `decision-spec.json`, `server.mjs`, `server.test.mjs` and `README.md` under a relative folder, and never over existing files unless asked. In the generated folder `node --test` runs the spec's `examples` against a fake Jev (no key, no network); `node server.mjs` serves it.

**Compaction.** Method after [fast-jev-compaction](https://github.com/tamaratran/fast-jev-compaction) (MIT): two `noul` questions per tool call — keep the call? keep its full result? — over a copy of the conversation in which tool results are reduced to their sizes. Text of either role is never rewritten; the first message and the newest `compactPreserveRecent` are pinned. Subagent transcripts and `precompute` runs are left to the engine.

**Topic compaction.** The engine's summary carries everything along, including the side questions that have nothing to do with the session. This cuts those out instead, and only those: it is deliberately coarse, clearing what obviously does not belong rather than trimming the context finely. One `noul` question per segment (is this a side question from a different field than the session's work?), dropped at `topicDropThreshold`; an unanswered segment stays. On live probes (jev-1.14.0; a Korean coding session, a Korean planning-document session, an English coding session) the side questions scored 0.96–0.98 and everything in the session's field 0.02–0.15, including a general question not about the session's code and a "from now on use X" decision. Jev sees an outline (each request cut to 300 characters, the head of the last reply, tool names and sizes), never tool output. Segments before your first prompt, a call still in flight, and the newest ones are never touched. When the cut alone saves less than `compactMinReduction`, the engine summarises what is left — without the dropped segments.

In a real session (2.1.345, a 9-request coding session with three side questions, `/compact` with this option on) the context panel's Messages row went from 22.8k to 14.9k tokens with no model call, the next request sent 21.5k input tokens instead of 30.5k, and the three answers were gone from the conversation while the six on-topic ones were intact; after the session was closed and resumed the numbers held (15.3k). Kept answers and tool results are written back rebuilt from their own text rather than as the engine's rows, because a resumed session otherwise reads the old conversation again through them; thinking blocks of kept turns go with that.

### Display

| Option | Default | Description |
|---|---|---|
| `logDecisions` | `true` | Transcript lines and a status line per decision |
| `logStyle` | `plain` | `plain` (a sentence) · `technical` (numbers line, pre-0.4 format) · `both` |
| `showBand` | `true` | Band above the prompt and note under Agent rows; hide with its button or `/jao band` (persisted) |

## What you see

| Surface | What it shows |
|---|---|
| Transcript line | One short line per request: kind of work and effort, or where it goes |
| Model-change line | Only when the main model changes |
| Band above the prompt | Fuller sentence of the last decision, with `numbers` and `hide` buttons |
| Agent row note | Dim note on what the router did to the call |

```
JAO 0.9.0 · 준비 · Jev(typesafe) · 한국어 · active
JAO · 만들기 → worker 위임 (sonnet/high) · 0.2s
JAO · 결정 적용: worker sonnet/high
```

`locale: en` writes the same in English (`JAO · build → worker (sonnet/high) · 0.2s`). With `logStyle: technical`:

```
[jao] kind=build(0.98) depth=2.0 heavy=0.82 risky=0.45 prose=0.10 continuity=0.91 → delegate worker (sonnet/high) · 190ms
```

| Command | Effect |
|---|---|
| `/jao status` | Backend, tiers, switches, last decision |
| `/jao last` | Last eight decisions, each as a sentence and its numbers |
| `/jao band` | Hide or show the band |
| `/jao off` / `/jao on` | Pause (persisted) or resume routing |
| `/jao stats` | Summary of the decision log |

## Next to another orchestration harness

JAO does not change what your own skills, hooks or harness set (D-016, D-024).

- **A session your harness launches with the `claude` CLI** from inside another session (its shell, a command hook): JAO stands down, so `--model` and the instructions the launcher gave are the only ones. Detected by `CLAUDE_CODE_CHILD_SESSION` in the process environment. A **`claude --bg` session** counts too (0.12.1): the background service starts it without that variable, so it is recognised by `CLAUDE_JOB_DIR`, which the service sets for every session it runs. That includes a `--bg` you start by hand in your own terminal, because the two cannot be told apart. `routeChildSessions: true` routes it anyway.
- **A session opened through the app's session tool**: its first prompt is the launcher's brief. JAO does not classify the brief and never changes that session's main model or effort (`keepLaunchedModel`).
- **A `claude -p` run from a plain terminal or cron script** looks the same as one you ran by hand, so it is routed. To switch JAO off for that run, pass settings: `--settings '{"pluginConfigs":{"jao-orchestrator@jao":{"options":{"mode":"off"}}}}'`, or remove the plugin from the run with `--settings '{"enabledPlugins":{"jao-orchestrator@jao":false}}'`.
- **`mode: "off"` versus `enabledPlugins: false`**: `mode: "off"` stops classification and routing only; the `jao-protocol` skill and the roster agent definitions stay in the session, and the model may still use them. `enabledPlugins: false` leaves nothing. (In a CLI-launched child session the roster and the skill stand down too, by default.)
- **When a hint and another instruction disagree**: the project's instructions and the user's own win (skill §1, §4.1); a hint is advice. Measured 2026-12-17 against a "do not delegate multi-file surveys" rule given through CLAUDE.md and through another plugin's `prompt.submit` hook: the rule was followed 6 of 6 times (sonnet main).
- **`autoNewSession` with a harness that opens sessions itself**: both may open one for the same request, so leave it off in such conversations. In a launched session, and for a brief, it never opens one.

## Privacy

With a key set, the prompt and (with `contextWindow` > 0) the last few user requests, each cut to 160 characters, go to the Jev backend. Set `contextWindow` to 0 (prompt only), point `typesafeBaseUrl` at your own gateway, or set `provider` to `builtin` (nothing sent). Hints and logs never carry the user's text. The optional extensions send more, and only when switched on: `/jao render` sends the block text of the answer being rendered, `compactWithJev` sends the conversation with every tool result reduced to its size on each compaction, `compactByTopic` sends an outline of it (each request cut to 300 characters, the head of the last reply, tool names and sizes), and a generated backend sends each route's `state` fields to the Jev API when it runs. With `approvalContext` on (the default), a short approval such as "go ahead" also sends the last 300 characters of the assistant's previous message as `state.offer`; set `approvalContext` to false to stop that. The `TYPESAFE_API_KEY` read inside a generated backend (`backend-runtime.ts`) belongs to the server you generate and run yourself, not to the plugin.

## Develop

```
python tools/sync_intents.py                 # regenerate hooks/generated.ts from spec/*.json
claude plugin validate plugins/jao-orchestrator
```

The repository carries only what the plugin needs to run (the `spec/` standard, the plugin, the docs). Tests, the measurement harness and raw results stay local.

[MIT](../../LICENSE): free to use, modify and redistribute, including commercially, with the copyright and license notice retained. Part of [Jev-Agent-auto-orchestration](../../README.md).
