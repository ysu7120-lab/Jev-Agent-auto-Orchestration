<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.en.svg" />
    <img src="docs/assets/hero-light.en.svg" alt="The right model, the right reasoning, the right question. Start with JAO. JAO splits mixed-topic requests across this conversation, subagents, new sessions and lighter models." width="860" />
  </picture>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-0.13.1-059669" alt="version 0.13.1" />
  <img src="https://img.shields.io/badge/Claude%20Code-plugin-334155" alt="Claude Code plugin" />
  <img src="https://img.shields.io/badge/license-MIT-64748b" alt="license MIT" />
</p>

> **Can a Claude subscription's tokens go further while the main conversation's context stays clean?**
>
> JAO uses the Jev intent-classification model to decide, per request, which model should answer and whether the work belongs in a separate session. It defines and implements a standard for saving tokens and protecting the main context. Use it, trim your spend, and keep your sessions focused.

<p align="center">
  <a href="spec/JAO-SPEC.en.md">Standard (English summary)</a> ·
  <a href="plugins/jao-orchestrator/README.md">Plugin</a> ·
  <a href="docs/MEASUREMENT.md">Measurement</a> ·
  <a href="docs/DECISIONS.md">Design decisions</a> ·
  <a href="docs/COMPARISON.md">Comparison with other routers</a>
</p>

---

## At a glance

**Before a prompt is sent, JAO classifies it once with Jev and decides where it is handled, by whom, with which model, and how deeply.**

- **Light turns go to lighter models.** Greetings and simple questions go to haiku; ordinary edits and writing go to sonnet. Hard questions are answered by the model you picked.
- **New topics go to new sessions.** When the topic shifts and the work is substantial, JAO proposes a new session. This is what makes JAO orchestration rather than a model router.
- **Reading happens outside.** Read-heavy work is done by a subagent, which returns a summary of about 15 lines.
- **Analysis goes up.** Root-cause analysis and reviews are raised to your main model or higher, or run with xhigh reasoning.

| Result | |
|---|---|
| Total cost of a light session | **−33%** |
| Cost of a session's first turn | **−98%** |
| Answer quality | No difference (human judgment) |
| English classification | **39/40** (97.5%) on a 40-prompt set |

> To start right away, the three steps under "Install and get started" are enough.

---

## Install and get started (Claude Code plugin)

In a terminal session:

```
/plugin install jao-orchestrator --marketplace ysu7120-lab/Jev-Agent-auto-orchestration
```

Desktop app: **+** next to the prompt → **Plugins** → **Add marketplace** → enter `ysu7120-lab/Jev-Agent-auto-orchestration` → **Add plugin**.

For development: `claude --plugin-dir plugins/jao-orchestrator`.

### Configuration

Settings live under **`options`** in `pluginConfigs` in `~/.claude/settings.json` (the key is `jao-orchestrator@jao` for a marketplace install, `jao-orchestrator` for `--plugin-dir`):

```json
{
  "pluginConfigs": {
    "jao-orchestrator@jao": {
      "options": {
        "typesafeApiKey": "<issue one at console.typesafe.ai>",
        "locale": "en"
      }
    }
  }
}
```

- `locale` selects the intent question set and the language of the hints and decision lines. Set it to `en` for English.
- Without a key, JAO falls back to Claude Code's built-in classifier and only **recommends and escalates** (no confidence score, so it never downgrades or forces).
- The built-in classifier does not report topic continuity (`continuity`), so **new-session proposals do not work without a key.**
- All options are in the [plugin README](plugins/jao-orchestrator/README.md).

### Using it

- In-session commands: `/jao status` · `/jao last` · `/jao stats` · `/jao band` · `/jao off` · `/jao on` (turn back on)
- Routing decisions appear in plain language in the band above the prompt and on the Agent line.

### First steps

1. Install with the command above and put `typesafeApiKey` in `~/.claude/settings.json`.
2. Open a new session. Installs and updates apply from the next session.
3. Work as usual. The decision shows in the band and on the Agent line; check state with `/jao status`.

---

## Install and get started (Codex CLI)

Codex users run `jao-codex` instead of `codex`. The screen is the ordinary Codex one; JAO only picks the main model and effort for each request.

You need Node.js 22.18 or later, Git, a signed-in Codex CLI (checked on 0.175.0) and a TypeSafe API key.

**1. Install the plugin** (once)

```powershell
codex plugin marketplace add ysu7120-lab/Jev-Agent-auto-orchestration
```

```powershell
codex plugin add jao-codex@jao
```

**2. Create the command** (once): open `codex` and type `$jao-setup`. It writes outside the workspace, so approve it when Codex asks.

**3. Add the key**: put the key from [console.typesafe.ai](https://console.typesafe.ai) into `typesafeApiKey` in `~/.codex/jao/config.json` (on Windows `%USERPROFILE%\.codex\jao\config.json`), or set `TYPESAFE_API_KEY`. Without a key Codex runs with no routing.

**4. Run**, in a new terminal:

```powershell
jao-codex
```

Each decision shows in the transcript as one line such as `JAO: chat → gpt-6-luna / low`. To continue a conversation use `jao-codex resume` (the `--remote` address Codex prints on exit cannot be reused).

Note: JAO does not apply to sessions started with plain `codex`, to `codex exec`, the desktop app or the IDE extension. It was checked on Windows, not on macOS or Linux. The [measured results](#measured-results) below come from Claude Code; nothing was measured on Codex. Messages from JAO are in Korean. Settings, updates and removal: [Codex plugin README](plugins/jao-codex/README.md) (Korean).

---

## Why it exists

Most Claude subscribers (Pro/Max) **handle everything with a single top-tier model**. That causes two losses.

1. **Token burn:** greetings, simple questions and typo fixes all run on the most expensive model with deep reasoning.
2. **Context pollution:** off-topic questions and folder-wide investigations pile up in the main conversation and degrade it.

**JAO's answer**

- **Classify the request before it is sent.**
- Push light turns down to lighter models and lower reasoning.
- **Split read-heavy and off-topic work into subagents or new sessions** and take back only a summary.
- Hard questions are still answered by the model you chose.

---

## Orchestration: new sessions by topic

JAO is orchestration, not just a model router, because it decides **where a request is handled**.

When the classification shows low `continuity` (how closely the request follows the previous conversation) and the work is substantial, JAO **proposes a new session** instead of continuing here.

- **Desktop app:** shows a new-session proposal with title and brief filled in from your request.
- **CLI:** asks one line: "The topic has changed; a new session is recommended. Continue here?"
- **If you choose to continue here:** a subagent of the matching role takes the work.
- **Open directly instead of proposing (off by default):** with `autoNewSession: true`, a substantial off-topic task opens a new session without a proposal, and that request is kept out of this conversation. This only works where the desktop app's session tools exist; otherwise JAO proposes as usual ([D-023](docs/DECISIONS.md)).

**Benefits**

- **The main context stays clear.** Unrelated topics are cut off at the point the topic changes instead of mixing in one conversation.
- **New topics start light.** No accumulated history means a small cache burden, and model switching and delegation apply from the first turn.
- **The original conversation stays alive.** Work you were continuing remains in its session so you can return to the same context later.
- **Nothing is forced.** It is a proposal; if you decline, the work is delegated, and if classification is uncertain JAO does nothing.
- **No over-splitting.** Light questions go to subagents rather than new sessions, so sessions do not multiply needlessly.

---

## How it works

One classification decides four things, and a hook applies the decision to the real model and effort.

| What is decided | Options |
|---|---|
| **Where** | This conversation · subagent · background · new session |
| **Who** | Role (scout · worker · expert · writer) |
| **Which model** | Tier (haiku · sonnet · opus · fable) |
| **How deeply** | effort |

If classification is late or uncertain, nothing is changed.

| kind | Default handling | Role | Example |
|---|---|---|---|
| `chat` | main · haiku | — | "Thanks!" |
| `lookup` (one fact) | main · haiku<br>(scout if broad) | scout | "How do I use VLOOKUP" |
| `edit` (local change) | main · sonnet<br>(delegate if multi-file) | worker / writer | "Translate this paragraph" |
| `build` (create) | **delegate** if read-heavy,<br>else main sonnet | worker / writer | "Add email verification" |
| `analyze` (cause/review) | main model · high<br>(expert if read-heavy) | expert | "Why is login returning 500s" |
| `research` (broad survey) | **background delegate**<br>if read-heavy | scout | "Research regulation trends" |
| `plan` (design/strategy) | main model · xhigh | — | "Let's shape the roadmap" |
| `operate` (execute) | main<br>(confirm first if risky) | — | "Delete the prod DB accounts" |
| Substantial work on a new topic | **recommend new session** | — | continuity < 0.3 |

**Role roster**

| Role | Model / effort | Notes |
|---|---|---|
| `scout` | haiku / low | read-only |
| `worker` | sonnet / medium | implementation and edits |
| `expert` | opus or higher / high | never modifies existing files; deliverables go to new files |
| `writer` | sonnet / medium | documents: reports, email, translation, summaries |

Tier and effort move up or down with the request's reasoning depth.

---

## Three core features

### 1. Light turns on lighter models: main-model switching

Even when your main model is fable or opus, greetings, simple questions and single-fact lookups are handled by **haiku**, and ordinary edits and writing by **sonnet** (spec §5 10a).

Conversely, when the main model is haiku or sonnet, a turn that needs a higher tier — root-cause analysis, design — **goes up to opus for that turn only** (`routeMainModelUp`, D-025). The next turn returns to the original model.

- Deep turns never go down. Analysis and design discussions are never answered by a model below the one you chose.
- The ceiling is the tier decided for that turn. Without `apexEnabled`, it does not exceed opus.
- A per-turn switch does not change the session's model. If you resume a session without specifying a model (`claude --resume`), Claude Code starts it on the previous turn's model; JAO remembers the original model, runs on it, and tells you in one line (`restoreMainModel`).

Turns with no decision (uncertain classification) **keep the previous turn's lower model** (§5 10b).

- The floor is sonnet.
- Anything that might be even slightly hard (depth ≥ 1.0) returns to the main model.
- A turn that returns from a lower model rewrites the accumulated increment to cache at main-model prices, so avoiding unnecessary returns is the key to the savings.
- When work on a lower model runs long, one request along the way goes to the main model to keep its cache alive (`keepMainCache`, D-030). Without it, the return rewrites the whole conversation, not just the increment.

### 2. Protecting the main context: read outside

Read-heavy work (`heavy`) is read by scout (haiku, read-only) or expert, which returns **only a summary of about 15 lines**.

- The subagent's reasoning and tool output never enter the main context.
- Substantial off-topic work gets a new-session proposal; light work goes to a subagent.
- A delegation brief is four lines — goal, context (files as paths only), done criteria, return format — and never pastes the whole conversation.
- Light build and research tasks are not delegated. Delegation only pays off with heavy tool traffic, so work is split off only when a lot must be read (D-012).

### 3. Hard questions go up: expert

Root-cause analysis, review and comparison are handled by `expert` at **or above** the main model's tier with high effort.

- If the main model is already top tier (fable or opus), JAO does not delegate and instead raises that turn's main effort to xhigh.
- Risky execution is never auto-delegated; the main model confirms first and does it directly.

---

## Using JAO with other orchestration harnesses

JAO does not override what your skills, hooks or harness have decided ([D-016](docs/DECISIONS.md), [D-024](docs/DECISIONS.md)).

| Situation | What JAO does |
|---|---|
| A session launched by another session via the `claude` CLI (running in that session's shell or command hooks) | **Steps back.** No classification, hints, model or reasoning changes, or new sessions, and no roster agents. The `--model` chosen by the launcher is used as-is |
| A session opened by another session through the app's session tools | The first instruction (the brief) is not classified, and that session's main model and reasoning are left alone. Requests a person types into it get a delegation hint only |
| Agents from the user, a project or other plugins | Model, reasoning and output format are left untouched |
| Hints differ from project instructions or another hook's rules | Project instructions and user directions win (a skill rule). Hints are advisory |

- **To use JAO inside launched sessions:** `routeChildSessions: true`. The measurement harness that evaluates JAO is one such case.
- **A `claude -p` launched from a person's terminal or a cron script** is indistinguishable from one a person ran by hand, so it is routed as usual. To turn JAO off for it, pass settings at launch:

  ```
  claude -p "…" --settings '{"pluginConfigs":{"jao-orchestrator@jao":{"options":{"mode":"off"}}}}'
  claude -p "…" --settings '{"enabledPlugins":{"jao-orchestrator@jao":false}}'
  ```

- **`mode: "off"` vs `enabledPlugins: false`:** `mode: "off"` only stops classification and routing; the `jao-protocol` skill and roster agent definitions stay in the session and the model may still use them. To remove JAO without a trace, disable the plugin with `enabledPlugins`. (In sessions launched by another session via the CLI, the roster and skill already step back by default, so there is nothing to turn off.)
- **Harnesses that open sessions themselves, and `autoNewSession`:** both can open sessions for the same request, so do not enable `autoNewSession` in such conversations (it is off by default). In launched sessions and briefs it does not open sessions even if on.

---

## How it differs from other Jev routers

Several model routers already use Jev. Compared with the 23 projects surveyed ([docs/ECOSYSTEM.md](docs/ECOSYSTEM.md)):

| | Other routers | JAO |
|---|---|---|
| **What is decided** | Model or effort (some pick skills) | **Where** (this conversation · subagent · background · new session) · **who** (role) · model · effort |
| **Context** | Not addressed | Offloaded reading, 15-line summaries, topic-shift detection |
| **Non-coding work** | Descriptions centered on coding tasks | Eight work types (including reports, translation, research) |
| **Form** | Often a proxy that takes over `ANTHROPIC_BASE_URL` | A plugin hook; install and go |
| **Standard** | Only implementations found in the surveyed range | A harness-independent spec plus 64 conformance vectors |

---

## Measured results

A set of 12 general-user sessions (84 turns of non-development work and personal tasks) and 25 single tasks were compared against fable sessions with the plugin off.

Method and progress are in [docs/MEASUREMENT.md](docs/MEASUREMENT.md); the measurement harness, fixtures and raw data are not published in the repository.

| Metric | Result |
|---|---|
| Total cost of a light session | **−33%** |
| Cost of a session's first turn | $0.21 → $0.003 (**−98%**) |
| Turns handled by a lower model | 19 of 24 |
| Single low-level request | $0.195 → $0.047 (**−76%**) |
| Answer quality | 23 ties · 1 loss (no difference) |
| Time to answer on easy turns | 8.5 s vs 8.3 s (same) |
| Machine-verified pass | 51/52 (baseline 49/52) |
| Main context on delegated tasks | worker −29% · writer −35% |
| Expert delegation from a sonnet main | context **−59%**, same accuracy |

- A light session means greetings, questions and small edits; the baseline is a fable main.
- The first turn is handled by haiku, which removes the fable prefix cache write.
- The 19 lower-model turns are 12 haiku and 7 sonnet.
- The single low-level request is a cold-start figure; 4 of 5 tasks were −98%.
- Answer quality is from 24 human-judged pairs.
- Main-turn count on delegated tasks fell from 10.8 to 3.0.

**Classifier accuracy in English.** On a 40-prompt English set (5 per kind, spanning development, work, writing and personal topics) run through the same harness (`jev-1.14.0`):

| Measure | Result |
|---|---|
| kind accuracy | **39/40 (97.5%)** |
| Average kind confidence | 0.96 |
| Average latency | 195 ms |
| Cost per classification | about $0.00007 |

The single miss was a conceptual question ("What's the difference between git rebase and merge?") classified as `analyze` instead of `lookup` at confidence 0.54 — a boundary case between the two kinds rather than a language effect.

---

## Recommended use

- **Just ask in plain English**, and set `locale: en` so the question set and hints match.
- **Leave the defaults on.** Since 0.8.0, main-model switching, the guard, return suppression and approval context are all on by default. Sessions with many light questions on a fable or opus main benefit most.
- **State the scope.** Phrases like "across this whole folder" or "scan every file" mark the request `heavy`, so scout or worker reads outside and returns only a summary, keeping the main conversation light.
- **Accept new-session proposals when the topic changes.** Unrelated topics stop mixing, which keeps the main context light. See the Orchestration section for details.

<details>
<summary><b>More</b> (hard questions · sonnet main · observe mode · previous behavior)</summary>

- **Just ask hard questions.** The guard protects the main model, so analysis and design questions never drop to a lower model. To delegate deeper analysis from a fable main, turn on fable expert delegation with `apexEnabled: true`.
- **Sonnet-main users** can raise the quality of hard analysis turns to opus level through expert delegation while keeping the main context under half its usual size.
- **Observe first.** Set `mode: "shadow"` and `recordStats: true` to record decisions only, then look at switch, return and delegation counts with `/jao stats` before turning it on. The decision log (`~/.claude/jao/stats.jsonl`) does not store prompt text.
- **For the previous behavior** (main model fixed, only effort adjusted), use `routeMainModel: false`.

</details>

---

## FAQ

**Does it force a new session?**
No. It is only a proposal, and choosing "continue here" hands the work to a subagent. If classification is late or uncertain, nothing changes.

**Does answer quality drop?**
Within what was measured, no difference (23 ties and 1 loss in 24 human-judged pairs). Hard questions are never moved to a lower model.

**Where do my prompts go?**
With a key set, the request text and a few previous requests (each truncated to 160 characters) are sent to the Jev backend (TypeSafe). Setting `contextWindow` to 0 sends only the request text; `provider: builtin` sends nothing. For short approvals such as "go ahead", the last 300 characters of the previous assistant message are also sent (turn off with `approvalContext: false`). User text never appears in hints or the decision log. Optional features may send more; see [Privacy in the plugin README](plugins/jao-orchestrator/README.md#privacy).

**Does it work without a key?**
It runs, but the built-in classifier only recommends and escalates. It does not lower the model or propose new sessions.

**How do I turn it off?**
`/jao off` in a session, or `mode: "off"` in settings. To only watch decisions, use `mode: "shadow"`.

**Does JAO change the model of sessions my harness launches?**
Not in sessions launched by another session. For the exact cases see [Using JAO with other orchestration harnesses](#using-jao-with-other-orchestration-harnesses).

---

## Repository layout

<details>
<summary><b>Show directory layout</b></summary>

```
spec/                         The standard (harness-independent)
  JAO-SPEC.en.md              English summary of the specification
  intents.en.json             Jev question set: the definition of classification
  routing-policy.default.json Default routing policy: the definition of decisions (0.6.0)
  vectors.json                64 conformance vectors: any implementation must pass them
plugins/jao-orchestrator/     Claude Code reference implementation (conformance level L2, 0.13.1)
  .claude-plugin/plugin.json  Manifest: options and defaults
  hooks/                      policy.ts (decisions) · jev.ts (API) · jao-orchestrator.tsx (hook) · session.ts (opening sessions) · ui-text.ts (user-facing text) · generated.ts (generated from spec), plus optional-feature modules
  agents/                     scout · worker · expert · writer
  skills/jao-protocol/        Delegation and handback protocol the main model follows (SKILL.md)
plugins/jao-codex/            Codex CLI adapter plugin: the jao-codex command (core/ is a copy of the decision core)
tools/sync_intents.py         spec JSON → generated.ts
tools/sync_codex.mjs          decision core → plugins/jao-codex/core
docs/COMPARISON.md            Comparison with jev-model-router
docs/DECISIONS.md             Design decision log D-001 to D-025
docs/MEASUREMENT.md           Measurement direction and progress (metrics · baselines · three-stage method · v3 results)
docs/UI-REFERENCES.md         UI examples that show routing decisions, and how JAO applies them
docs/VISIBILITY.md            Subagent visibility: where it shows now · where it is recorded · linked-session mapping design (on hold)
docs/HARNESS-VS-PLUGIN.md     Where to implement the same JAO: plugin · classic hook · Agent SDK · built into the engine
docs/ECOSYSTEM.md             Comparison of 23 similar projects from awesome-jev, and what to add to JAO (by priority)
```

</details>

To change the standard: edit `spec/*.json` → regenerate `generated.ts` with `python tools/sync_intents.py` → reload the plugin. The conformance vectors in `spec/vectors.json` are the bar an implementation must pass.

---

## License

[MIT](LICENSE). Use, modification, redistribution and commercial use are all free; redistributions must carry the copyright notice and license text. The classification backend [Jev](https://typesafe.ai/blog/introducing-system-one-models-and-jev) is a TypeSafe AI service.
