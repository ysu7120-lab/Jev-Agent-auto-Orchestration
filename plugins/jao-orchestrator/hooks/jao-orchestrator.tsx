/**
 * jao-orchestrator — Claude Code mod. Reference implementation of the JAO
 * standard (spec/JAO-SPEC.md), conformance level L2.
 *
 * On every prompt it asks Jev (TypeSafe's System One decision model) six
 * questions in one call — the nature of the work, its reasoning depth,
 * whether it reads a lot, whether it is irreversible, whether the deliverable
 * is prose, and whether it continues the current topic — and turns the
 * answers into a decision: where the work runs (inline, a subagent, a
 * background subagent, a new session), which roster role takes it, on which
 * model tier and at what effort.
 *
 * What it does with the decision, each on its own switch:
 *   prompt.submit  attaches a hidden context block telling the main model
 *                  to delegate (or to confirm a risky action)      injectHints
 *   turn.step      sets the main loop's effort for the turn       routeMainEffort
 *   tool.call      reads an Agent call to a roster role (never rewrites its
 *   (Agent)        input) and remembers the decision's model for its spawn
 *   agent.spawn    sets that roster agent's model                 routeSubagents
 *                  Any other agent (built-in, the person's own, another
 *                  plugin's) keeps its own model and effort: D-016
 *   /jao           status · on · off · last · stats · band
 *   ui.render      a band above the prompt with the last decision in plain
 *   (AbovePrompt,  words, and a note under each Agent call's row saying what
 *   ToolUse)       the router did to it                              showBand
 *
 * Three optional extensions, all off by default (D-018..D-020), each its own
 * switch and each using the same Jev key and endpoint as the router:
 *   /jao render    a catalog-constrained rendering of the last answer —
 *                  Jev picks the component per block              renderEnabled
 *   jao_backend_scaffold  a tool that turns a decision spec into a
 *                  Jev-backed Node service                        backendEnabled
 *   session.compact  replaces the engine's summary with Jev's keep/drop
 *                  verdicts on tool calls, everything kept verbatim compactWithJev
 *                  and/or drops segments off the session's field (original
 *                  archived, a stub left)
 *                                                                  compactByTopic
 *
 * What it writes in the transcript is shaped by `logStyle`: `plain` (a
 * sentence a newcomer can read), `technical` (the numbers line) or `both`.
 * All wording lives in ui-text.ts.
 *
 * Modes (option `mode`): `active` applies decisions; `shadow` classifies and
 * records them but changes nothing, for measuring before trusting; `off`
 * does nothing. With `recordStats` on, every classification appends one line
 * of labels and numbers (never the user's text) to a JSONL ledger under the
 * Claude config folder, so decisions can be audited and thresholds tuned.
 *
 * Safeguards: the main loop's model never goes down on a deep turn, goes up
 * only to the tier the turn was decided to need (D-025), and an undecided turn
 * keeps the previous lower model (D-013, D-015; `routeMainModel: false` leaves
 * the model alone); a resumed session that the engine started on the last
 * turn's model runs on its own model again (D-025, `restoreMainModel`); a classifier that fails
 * `breakerLimit` times in a row is not called again this session
 * (passthrough); an Agent call's input is never rewritten (auto mode refuses
 * a call whose input a hook changed) and only roster agents are routed; a
 * resumed agent keeps its model.
 *
 * Every failure path is fail-open: a classifier error, a timeout or a low
 * confidence leaves the request exactly as the engine built it. The router
 * never blocks a turn.
 *
 * Privacy: with a key set, the prompt text (and, when contextWindow > 0,
 * the user's last few requests, truncated) is sent to the Jev backend. With
 * no key, the engine's built-in classifier answers and nothing leaves the
 * machine. The key comes from the plugin's `typesafeApiKey` option only.
 */
import { atom, read, update } from 'claude-code'
import type { EngineInterface, HookStream, Register, RenderNode, TurnStepChunk, TurnStepResult } from 'claude-code'
import { DEFAULT_POLICY, INTENTS, SPEC_VERSION } from './generated'
import { DEFAULT_BASE_URL, DEFAULT_MODEL, averageAnswers, builtinAnswers, endpoint, parseAnswers, requestBody, requestHeaders } from './jev'
import { askBody, parseWireAnswers } from './jev-ask'
import type { WireAnswers, WireQuestion } from './jev-ask'
import { compactMessages, detachKept, sizeOf } from './compaction'
import type { CompactMessage } from './compaction'
import { pruneArchives, topicPrune } from './topic'
import { findSessionTool, movedNotice, sessionInput, sessionStarted, sessionTitle, startedSessionId } from './session'
import { SPEC_FORMAT, EXAMPLE_SPEC, generateFiles, safeRelativeDir, validateServiceSpec } from './backend'
import { planRender, renderHtml, renderMarkdown } from './render'
import {
  KINDS,
  aliasOfModel,
  bareCommand,
  continuedMainModel,
  isRequestOrigin,
  joinsRunningTurn,
  breaker,
  decide,
  describeDecision,
  describeStatus,
  fnv1a,
  hintText,
  isApproval,
  isChildSession,
  isLauncherBrief,
  isOwnBrief,
  lastAssistantTail,
  ledgerRow,
  mainEffortFor,
  mainModelFor,
  stickyMainModel,
  restoredMainModel,
  parseMode,
  pendingDecisions,
  isTypedRequest,
  recentFrom,
  recordCache,
  refreshesMainCache,
  stripReminders,
  summaryLine,
} from './policy'
import type { CacheRecord } from './policy'
import type { Answers, Decision, Effort, IntentSet, LedgerRow, Locale, Mode, Policy } from './types'
import type { BandState } from '../types'
import {
  agentNoteText,
  bandText,
  mainLoopText,
  offText,
  plainDecision,
  plainStatus,
  readyText,
  restoredModelText,
  standDownText,
} from './ui-text'
import type { AgentNote } from './ui-text'

const TAG = '[jao]'
const ROSTER_PREFIX = 'jao-orchestrator:'
/** The plugin's own version (plugin.json); SPEC_VERSION is the standard's. */
const PLUGIN_VERSION = '0.13.1'
const CONTEXT_CHARS = 160
/** How much of the assistant's last message goes out as `state.offer` on a short approval (D-011). */
const OFFER_CHARS = 300
/** The desktop app's end-of-turn question tool; its `ask` is the best `state.offer` a harness can give. */
const WRAP_UP_TOOL = 'mcp__ccd_turn__wrap_up'
const LEDGER_MAX_LINES = 5000
const AGENT_NOTES_MAX = 200

// The band's values live in $.state so a write redraws it (contract: ../types).
const band = atom({ plugin: 'jao-orchestrator', key: 'band' } as const, null)
const bandNumbers = atom({ plugin: 'jao-orchestrator', key: 'bandNumbers' } as const, false)
const BAND_HIDDEN_KEY = 'jao.bandHidden'
/** §5 10b input: the previous turn's main model, kept with the conversation (each `-p --resume` turn is a new process). */
const PREV_MAIN_MODEL = { plugin: 'jao-orchestrator', key: 'prevMainModel' } as const
/** §5 10d input: which models still have this conversation cached, kept with it like the model above (D-030). */
const CACHE_RECORD = { plugin: 'jao-orchestrator', key: 'cacheRecord' } as const
/** Whether the previous request's hint sent the work elsewhere, kept with the conversation like the model above. */
const PREV_HINT_AWAY = { plugin: 'jao-orchestrator', key: 'prevHintAway' } as const
/** D-024: another session opened this one through the app's session tool; kept with the conversation (a resumed session reads it back). */
const LAUNCHED = { plugin: 'jao-orchestrator', key: 'launched' } as const

interface Config {
  /** Resolved backend (`typesafe` only when `typesafeApiKey` is set). */
  provider: 'typesafe' | 'builtin'
  /** The `provider` option as given: `auto`, `typesafe` or `builtin`. */
  forced: string
  apiKey: string
  url: string
  jevModel: string
  timeoutMs: number
  /** Jev calls per classification, averaged (§3.1 self-consistency); 1 = one call. */
  classifySamples: number
  locale: Locale
  intents: IntentSet
  /** Hash of the question set actually sent, for the ledger. */
  specHash: string
  mode: Mode
  recordStats: boolean
  ledgerPath: string
  breakerLimit: number
  routeMainEffort: boolean
  routeMainModel: boolean
  routeSubagents: boolean
  enforceRoster: boolean
  injectHints: boolean
  hintInline: boolean
  contextWindow: number
  logDecisions: boolean
  logStyle: LogStyle
  showBand: boolean
  policy: Policy
  /** D-018: `/jao render`. */
  renderEnabled: boolean
  renderMinConfidence: number
  renderMaxBlocks: number
  renderDir: string
  /** D-019: the `jao_backend_scaffold` tool. */
  backendEnabled: boolean
  /** D-020: replace the engine's compaction summary with Jev's verdicts on tool calls. */
  compactWithJev: boolean
  compactKeepThreshold: number
  compactPreserveRecent: number
  compactMinReduction: number
  compactMaxStateTokens: number
  compactMaxRequestTokens: number
  compactTruncateHead: number
  /** Latency budget of the extensions' Jev calls (render, compaction), in ms. */
  extensionTimeoutMs: number
  /** D-022: drop segments of the conversation that are clearly off the session's subject. */
  compactByTopic: boolean
  topicDropThreshold: number
  topicKeepRecentSegments: number
  topicArchive: boolean
  topicArchiveDir: string
  /** D-022: how many compactions' worth of archived segments are kept; older ones are removed. 0 keeps all. */
  topicArchiveKeep: number
  /** D-023: open the new session instead of suggesting it, for a request that moves to another subject. */
  autoNewSession: boolean
  /** D-023: only when the continuity score is under this (stricter than the policy's `offTopic`). */
  autoNewSessionBelow: number
  /** D-023: at most this many sessions opened per conversation. */
  autoNewSessionMax: number
  /** D-024: route a session that another Claude Code session started from its shell or a hook. Off: such a session is left exactly as launched. */
  routeChildSessions: boolean
  /** D-024: in a session another session opened through the app's session tool, never change the main loop's model or effort. */
  keepLaunchedModel: boolean
  /** D-025: when a resumed session starts on the model JAO put its last turn on, run it on the session's own model. */
  restoreMainModel: boolean
}

/** How the transcript lines read: a sentence, the numbers line, or the sentence with the numbers under it. */
type LogStyle = 'plain' | 'technical' | 'both'

/** One remembered decision for `/jao last`: the sentence and its numbers. */
interface Remembered {
  plain: string
  numbers: string
}

/** What the module keeps between hooks. Single slots: main-loop turns run one at a time. */
interface State {
  /** D-023: sessions this conversation has opened so far. */
  sessionsOpened: number
  /** D-024: this process was started from inside another Claude Code session; null until read from the environment. */
  child: boolean | null
  /** D-024: this session's first prompt was another session's brief (not JAO's own); null until read from the conversation. */
  launched: boolean | null
  /** Read from $.store once per process; /jao on|off writes both. */
  enabled: boolean | null
  /** Samples that reached the last classification (for the ledger). */
  lastSamples: number
  announced: boolean
  turnDecision: Decision | null
  appliedTurnId: string | undefined
  applied: { model?: string; effort?: Effort } | null
  recentDecisions: Remembered[]
  /** What the router did to each Agent call, by tool_use_id, for the note under its row. */
  agentNotes: Map<string, AgentNote>
  /** The model a roster Agent call's spawn is to run on, by the call's prompt (tool.call → agent.spawn). */
  subagentCache: Map<string, string>
  /** The turn about to start was not asked by a person (a background task's notification): it continues the previous turn's model (D-017). */
  continuation: boolean
  breaker: ReturnType<typeof breaker>
  /** The ledger file once its folder is known; '' until resolved, null when unavailable. */
  ledgerFile: string | null
  /** The main loop's model as last seen on turn.step; null before the first turn (D-010 rules then do not apply). */
  mainModel: string | null
  /** The model the previous turn actually ran on, after any §5 10a/10b change; null before the first turn (§5 10b input). */
  prevMainModel: string | null
  /** D-025: the engine's model at this process's first routed turn of the conversation; null before it. */
  firstModel: string | null
  /** D-025: the session's own model, when the engine resumed the conversation on the last turn's; null when the engine's model stands. */
  restore: string | null
  /** D-025: the conversation the fields above belong to (its transcript); undefined before the first turn. */
  conversation: string | null | undefined
  /** What was last written as PREV_MAIN_MODEL, so an unchanged value is not written again. */
  keptWritten: string | null
  /** D-030: the prompt caches of this conversation; undefined until read back from it. */
  cacheRecord: CacheRecord | null | undefined
  /** The last hint told the model to delegate or open a session; null until read from the conversation. */
  prevHintAway: boolean | null
  /** The last prompt's classifier answers, kept for an undecided turn's §5 10b check; cleared once the turn consumes them. */
  lastAnswers: Answers | null
  /** The question the assistant asked at the end of the last turn (desktop wrap-up ask + button labels); preferred `state.offer` for a short approval (D-011). */
  lastOffer: string | null
}

function readConfig(options: Record<string, unknown>): Config {
  const text = (key: string, fallback: string) =>
    typeof options[key] === 'string' && options[key] ? (options[key] as string) : fallback
  const number = (key: string, fallback: number, min = -Infinity, max = Infinity) =>
    typeof options[key] === 'number' && Number.isFinite(options[key]) ? Math.min(max, Math.max(min, options[key] as number)) : fallback
  const flag = (key: string, fallback: boolean) =>
    typeof options[key] === 'boolean' ? (options[key] as boolean) : fallback

  const apiKey = text('typesafeApiKey', '')
  const forced = text('provider', 'auto')
  const provider: Config['provider'] =
    forced === 'builtin' ? 'builtin' : forced === 'typesafe' ? (apiKey ? 'typesafe' : 'builtin') : apiKey ? 'typesafe' : 'builtin'
  const locale: Locale = text('locale', 'ko') === 'en' ? 'en' : 'ko'
  const routeMainEffort = flag('routeMainEffort', true)
  const routeMainModel = flag('routeMainModel', DEFAULT_POLICY.main.routeModel)
  const effortOption = (key: string, fallback: Effort): Effort => {
    const v = text(key, '')
    return v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh' ? v : fallback
  }

  const policy: Policy = {
    ...DEFAULT_POLICY,
    tiers: {
      fast: text('fastModel', DEFAULT_POLICY.tiers.fast),
      balanced: text('balancedModel', DEFAULT_POLICY.tiers.balanced),
      deep: text('deepModel', DEFAULT_POLICY.tiers.deep),
      apex: text('apexModel', DEFAULT_POLICY.tiers.apex),
    },
    apexEnabled: flag('apexEnabled', DEFAULT_POLICY.apexEnabled),
    thresholds: {
      ...DEFAULT_POLICY.thresholds,
      minKindConfidence: number('minKindConfidence', DEFAULT_POLICY.thresholds.minKindConfidence, 0, 1),
      minRouteProbability: number('minRouteProbability', DEFAULT_POLICY.thresholds.minRouteProbability ?? 0, 0, 1) || null,
    },
    main: {
      ...DEFAULT_POLICY.main,
      routeEffort: routeMainEffort,
      routeModel: routeMainModel,
      delegateEffort: effortOption('delegateEffort', DEFAULT_POLICY.main.delegateEffort),
      // D-013 option: with routeMainModel on, only switch below the main's tier and never on a deep turn
      modelSwitchGuard: flag('routeMainModelGuard', DEFAULT_POLICY.main.modelSwitchGuard ?? false),
      // D-015 option (§5 10b): an undecided turn keeps the previous turn's lower model (depth under stickyMaxDepth, never below the floor tier)
      // D-025 option (§5 10a): a decided tier above the main's raises this turn to that tier's model
      modelSwitchUp: flag('routeMainModelUp', DEFAULT_POLICY.main.modelSwitchUp ?? false),
      stickyModel: flag('stickyMainModel', DEFAULT_POLICY.main.stickyModel ?? false),
      stickyMaxDepth: number('stickyMaxDepth', DEFAULT_POLICY.main.stickyMaxDepth ?? 1.0, 0),
      // D-026 option (§5 11a), off by default: a prose analyze/plan turn that is neither deep nor risky is not raised past this
      holdLowerModel: flag('holdLowerMainModel', DEFAULT_POLICY.main.holdLowerModel ?? false),
      // D-030 (§5 10d): one step of a long lower-model turn on the session's model keeps that model's prompt cache
      ...(DEFAULT_POLICY.main.cacheRefresh ? { cacheRefresh: { ...DEFAULT_POLICY.main.cacheRefresh, enabled: flag('keepMainCache', DEFAULT_POLICY.main.cacheRefresh.enabled) } } : {}),
      raiseOnlyDeep: flag('raiseEffortOnlyDeep', DEFAULT_POLICY.main.raiseOnlyDeep ?? false),
      proseEffortCap: options.proseEffortCap === 'off' ? null : options.proseEffortCap === 'high' ? 'high' : (DEFAULT_POLICY.main.proseEffortCap ?? null),
    },
    // D-011 options, all off by default: see docs/DECISIONS.md
    handback: { ...DEFAULT_POLICY.handback, relayVerbatim: flag('relayHandback', DEFAULT_POLICY.handback.relayVerbatim ?? false) },
    modifiers: {
      ...DEFAULT_POLICY.modifiers,
      delegate: { baseRequiresHeavy: flag('delegateHeavyOnly', DEFAULT_POLICY.modifiers.delegate?.baseRequiresHeavy ?? false) },
    },
    approval: {
      maxChars: DEFAULT_POLICY.approval?.maxChars ?? 30,
      sendOffer: flag('approvalContext', DEFAULT_POLICY.approval?.sendOffer ?? false),
    },
  }

  const intents = INTENTS[locale]
  return {
    provider,
    forced,
    apiKey,
    url: endpoint(text('typesafeBaseUrl', DEFAULT_BASE_URL)),
    jevModel: text('typesafeModel', DEFAULT_MODEL),
    // 100 ms..9 s: below, every call fails; above, the engine's 10 s hook budget cuts the turn first
    timeoutMs: number('timeoutMs', 1200, 100, 9000),
    classifySamples: Math.min(5, Math.max(1, Math.floor(number('classifySamples', 3)))),
    locale,
    intents,
    specHash: fnv1a(JSON.stringify(intents.questions)),
    mode: parseMode(options.mode),
    recordStats: flag('recordStats', false),
    ledgerPath: text('ledgerPath', ''),
    breakerLimit: Math.max(1, Math.floor(number('breakerLimit', 3))),
    routeMainEffort,
    routeMainModel,
    routeSubagents: flag('routeSubagents', true),
    enforceRoster: flag('enforceRoster', true),
    injectHints: flag('injectHints', true),
    hintInline: flag('hintInline', false),
    contextWindow: Math.max(0, Math.floor(number('contextWindow', 4))),
    logDecisions: flag('logDecisions', true),
    logStyle: ((v) => (v === 'technical' || v === 'both' ? v : 'plain'))(text('logStyle', 'plain')),
    showBand: flag('showBand', true),
    policy,
    renderEnabled: flag('renderEnabled', false),
    renderMinConfidence: Math.min(1, Math.max(0, number('renderMinConfidence', 0.5))),
    renderMaxBlocks: Math.min(60, Math.max(1, Math.floor(number('renderMaxBlocks', 24)))),
    renderDir: text('renderDir', ''),
    backendEnabled: flag('backendEnabled', false),
    compactWithJev: flag('compactWithJev', false),
    compactKeepThreshold: Math.min(1, Math.max(0, number('compactKeepThreshold', 0.5))),
    compactPreserveRecent: Math.max(2, Math.floor(number('compactPreserveRecent', 6))),
    compactMinReduction: Math.min(1, Math.max(0, number('compactMinReduction', 0.25))),
    compactMaxStateTokens: Math.max(2000, Math.floor(number('compactMaxStateTokens', 25000))),
    compactMaxRequestTokens: Math.max(4000, Math.floor(number('compactMaxRequestTokens', 30000))),
    compactTruncateHead: Math.max(50, Math.floor(number('compactTruncateHead', 300))),
    extensionTimeoutMs: Math.max(1000, Math.floor(number('extensionTimeoutMs', 8000))),
    compactByTopic: flag('compactByTopic', false),
    topicDropThreshold: Math.min(1, Math.max(0.5, number('topicDropThreshold', 0.8))),
    topicKeepRecentSegments: Math.max(1, Math.floor(number('topicKeepRecentSegments', 2))),
    topicArchive: flag('topicArchive', true),
    topicArchiveDir: text('topicArchiveDir', ''),
    topicArchiveKeep: Math.max(0, Math.floor(number('topicArchiveKeep', 20))),
    autoNewSession: flag('autoNewSession', false),
    autoNewSessionBelow: Math.min(1, Math.max(0, number('autoNewSessionBelow', 0.15))),
    autoNewSessionMax: Math.max(1, Math.floor(number('autoNewSessionMax', 3))),
    routeChildSessions: flag('routeChildSessions', false),
    keepLaunchedModel: flag('keepLaunchedModel', true),
    restoreMainModel: flag('restoreMainModel', true),
  }
}

/**
 * D-024. Whether this process is a session another Claude Code session started
 * (a `claude` run from its shell or a command hook). Read once; an environment
 * that cannot be read is an ordinary session.
 */
async function isChild($: EngineInterface, state: State): Promise<boolean> {
  if (state.child === null) {
    try {
      state.child = isChildSession(await $.env.get('CLAUDE_CODE_CHILD_SESSION'), await $.env.get('CLAUDE_JOB_DIR'))
    } catch {
      state.child = false
    }
  }
  return state.child
}

/** D-024: a child session is its launcher's. Unless `routeChildSessions` is on, the router does nothing in it. */
async function standsDown($: EngineInterface, config: Config, state: State): Promise<boolean> {
  return !config.routeChildSessions && (await isChild($, state))
}

/** D-024: whether this conversation began with another session's brief; memory first, else the value kept with it. */
async function readLaunched($: EngineInterface, state: State): Promise<boolean> {
  if (state.launched !== null) return state.launched
  try {
    const { value } = await $.state.get(LAUNCHED)
    state.launched = value === true
  } catch {
    state.launched = false
  }
  return state.launched
}
async function noteLaunched($: EngineInterface, state: State): Promise<void> {
  state.launched = true
  try {
    await $.state.set(LAUNCHED, true, { lasts: 'transcript' })
  } catch {
    // a state write that fails never touches routing
  }
}

async function isEnabled($: EngineInterface, config: Config, state: State): Promise<boolean> {
  if (config.mode === 'off') return false
  if (await standsDown($, config, state)) return false
  if (state.enabled === null) {
    const stored = await $.store.get('jao.enabled')
    state.enabled = stored === undefined ? true : stored !== false
  }
  return state.enabled
}

/** Writes one transcript line in the configured style: the sentence, the technical line, or both. */
function say($: EngineInterface, config: Config, plain: string, technical: string): void {
  if (config.logStyle !== 'technical' && plain) $.ui.log(plain)
  if (config.logStyle !== 'plain') $.ui.log(config.logStyle === 'both' ? `  ${technical}` : `${TAG} ${technical}`)
}

/** Said once, the first time a hook runs: a router that loaded and one that never loaded are otherwise told apart only by silence. */
async function announce($: EngineInterface, config: Config, state: State): Promise<void> {
  if (state.announced) return
  state.announced = true
  if (!config.logDecisions) return
  if (config.mode !== 'off' && (await standsDown($, config, state))) {
    say($, config, standDownText(PLUGIN_VERSION, config.locale), `JAO ${PLUGIN_VERSION} · child session (started from another Claude Code session): standing down, nothing is classified or changed (routeChildSessions)`)
    return
  }
  const backend =
    config.provider === 'typesafe'
      ? `typesafe (${config.url}, ${config.jevModel})`
      : 'built-in classifier (no key: advisory only)'
  const switches = [
    config.routeMainEffort && 'main effort',
    config.routeMainModel && 'main model',
    config.routeSubagents && 'subagents',
    config.injectHints && 'hints',
  ].filter(Boolean)
  const technical = `JAO ${PLUGIN_VERSION} ready · ${config.locale} · ${config.mode} · ${backend} · routing ${switches.join(', ') || 'nothing'}${config.recordStats ? ' · ledger on' : ''}`
  const plain = readyText({ version: PLUGIN_VERSION, provider: config.provider, mode: config.mode }, config.locale)
  say($, config, plain, technical)
}

/** Asks the band and the Agent rows to draw again (the state they read is not an atom). A host without it still routes. */
function redraw($: EngineInterface): void {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // nothing to redraw on this host
  }
}

/** Hides or shows the band for good (persisted); `/jao band` and the band's own button call it. */
async function setBandHidden($: EngineInterface, hidden: boolean): Promise<void> {
  await $.store.set(BAND_HIDDEN_KEY, hidden)
  redraw($)
}

/** One classification: Jev when a key is set, else the engine's classifier. Null on any failure; none at all once the breaker is open. */
async function classify(
  $: EngineInterface,
  config: Config,
  state: State,
  request: string,
  recent: readonly string[],
  offer: string | null = null,
): Promise<Answers | null> {
  if (state.breaker.open) return null
  const fail = (why: string): null => {
    const opened = state.breaker.failed()
    if (config.logDecisions) {
      $.ui.log(
        opened
          ? `${TAG} ${why}; ${state.breaker.failures} failures in a row, classifier off for this session (/jao on resets)`
          : `${TAG} ${why}; leaving the request alone`,
      )
    }
    return null
  }
  if (config.provider === 'typesafe') {
    try {
      const body = requestBody(config.intents, config.jevModel, request, recent, offer)
      // §3.1 self-consistency: `classifySamples` calls in parallel, the answers
      // averaged. A sample that errors or is late is dropped; only a turn with no
      // answer at all counts against the breaker. One shared timeout covers them all.
      const sample = async (): Promise<Answers> => {
        const response = await $.http.fetch(config.url, { method: 'POST', headers: requestHeaders(config.apiKey), body })
        if (!response.ok) throw new Error(`jev responded ${response.status}`)
        const answers = parseAnswers(response.text)
        if (!answers) throw new Error('jev answered in an unexpected shape')
        return answers
      }
      // The samples that answered inside the budget are used; one slow sample
      // does not throw the others away (three parallel calls are as slow as the slowest).
      const got: Answers[] = []
      const errors: unknown[] = []
      const all = Promise.all(
        Array.from({ length: config.classifySamples }, () => sample().then((a) => void got.push(a), (error) => void errors.push(error))),
      ).then(() => true as const)
      const finished = await Promise.race([all, $.clock.sleep(config.timeoutMs)])
      const answers = [...got]
      if (answers.length === 0) {
        if (!finished) return fail(`classification passed ${config.timeoutMs}ms`)
        const reason = errors[0]
        return fail(reason instanceof Error ? reason.message : String(reason ?? 'jev gave no answer'))
      }
      state.breaker.succeeded()
      state.lastSamples = answers.length
      return averageAnswers(answers)
    } catch (error) {
      return fail(`classification failed: ${String(error)}`)
    }
  }
  try {
    const answers = builtinAnswers(await $.model.classify(request, KINDS))
    if (!answers) return fail('built-in classifier gave no kind')
    state.breaker.succeeded()
    return answers
  } catch (error) {
    return fail(`built-in classifier failed: ${String(error)}`)
  }
}

/**
 * One System One request with questions the caller made up (the extensions').
 * Needs a TypeSafe key — the built-in classifier cannot answer these. Throws on
 * a missing key, a timeout, an HTTP error or an unreadable response; every
 * caller treats that as "leave it as it was".
 */
async function jevAsk(
  $: EngineInterface,
  config: Config,
  state: State,
  jevState: unknown,
  questions: Record<string, WireQuestion>,
  timeoutMs: number,
): Promise<WireAnswers> {
  if (config.provider !== 'typesafe') throw new Error('no TypeSafe key (set typesafeApiKey)')
  const call = async (): Promise<WireAnswers> => {
    const response = await $.http.fetch(config.url, { method: 'POST', headers: requestHeaders(config.apiKey), body: askBody(config.jevModel, jevState, questions) })
    if (!response.ok) throw new Error(`jev responded ${response.status}`)
    const answers = parseWireAnswers(response.text)
    if (!answers) throw new Error('jev answered in an unexpected shape')
    return answers
  }
  const settled = await Promise.race([call(), $.clock.sleep(timeoutMs)])
  if (settled === undefined) throw new Error(`jev request passed ${timeoutMs}ms`)
  return settled as WireAnswers
}

/** The text of the nth most recent assistant message (1 = the last), or null. */
async function nthAssistantText($: EngineInterface, n: number): Promise<string | null> {
  const rows = await $.session.messages()
  const texts = (Array.isArray(rows) ? rows : []).filter((r) => r.role === 'assistant' && typeof r.text === 'string' && r.text.trim() !== '').map((r) => r.text)
  return texts[texts.length - n] ?? null
}

/** A folder for generated files: the option, else `<config root>/jao/<leaf>`; null when neither is known. */
async function dataDir($: EngineInterface, configured: string, leaf: string): Promise<string | null> {
  if (configured) return configured.replace(/[\\/]+$/, '')
  const root = await dataRoot($)
  return root ? `${root}/${leaf}` : null
}

/**
 * Where this plugin keeps its files when an option names no place: the plugin's
 * own data folder (kept across updates; the engine makes it), else
 * `<config root>/jao` in the sessions that have a config root. An ordinary
 * session has none, which left every default location unknown before 0.10.0.
 */
async function dataRoot($: EngineInterface): Promise<string | null> {
  try {
    const data = (await $.process.hookEnv()).CLAUDE_PLUGIN_DATA
    if (typeof data === 'string' && data.trim()) return data.trim().replace(/[\\/]+$/, '')
  } catch {
    // no data folder here; try the config root
  }
  try {
    const root = (await $.session.info()).configRoot
    return root ? `${root.replace(/[\\/]+$/, '')}/jao` : null
  } catch {
    return null
  }
}

/** The user's last few requests for the continuity question; none when the window is 0 or the transcript is unreadable. */
async function readRecent($: EngineInterface, config: Config): Promise<string[]> {
  if (config.contextWindow === 0) return []
  try {
    const rows = await $.session.messages()
    return Array.isArray(rows) ? recentFrom(rows, config.contextWindow, CONTEXT_CHARS) : []
  } catch {
    return []
  }
}

/**
 * What a short approval refers to (D-011): the question the assistant asked
 * through the desktop wrap-up (recorded at tool.call), else the tail of its
 * last message. Measured on 6 labeled approvals: with the explicit question
 * Jev decided 5 of 6 (0 before); with the message tail alone only 2.
 */
/** The previous turn's main model for §5 10b: this process's memory first, else the value kept with the conversation. */
async function readPrevMainModel($: EngineInterface, state: State): Promise<string | null> {
  if (state.prevMainModel) return state.prevMainModel
  try {
    const { value } = await $.state.get(PREV_MAIN_MODEL)
    return value?.model ?? null
  } catch {
    return null
  }
}
/**
 * Remember the model this turn runs on and the session's own model at this
 * turn, in memory and with the conversation: the next turn's §5 10b reads the
 * first, and a resumed process reads both (D-025).
 */
async function notePrevMainModel($: EngineInterface, state: State, model: string | null, base: string | null, keep: boolean): Promise<void> {
  state.prevMainModel = model
  if (!keep || !model) return
  const value = base ? { model, base } : { model }
  const written = JSON.stringify(value)
  if (written === state.keptWritten) return
  try {
    await $.state.set(PREV_MAIN_MODEL, value, { lasts: 'transcript' })
    state.keptWritten = written
  } catch {
    // a state write that fails never touches routing
  }
}

/**
 * D-025. The model this turn treats as the session's own. The engine's, except
 * in a resumed conversation that the engine started on the model JAO had put
 * its last turn on: then the model the session had before that turn, read from
 * what that turn left with the conversation. Checked once per conversation and
 * process; a model the person picks afterwards (`/model`) stands.
 */
async function sessionModel($: EngineInterface, config: Config, state: State, engineModel: string | undefined): Promise<string | undefined> {
  if (!engineModel || !config.policy.main.routeModel) return engineModel
  let conversation: string | null = null
  try {
    conversation = (await $.session.info()).transcriptPath ?? null
  } catch {
    conversation = null
  }
  if (conversation !== state.conversation) {
    // another conversation in the same process (/resume, /clear): nothing of the old one applies
    if (state.conversation !== undefined) {
      state.firstModel = null
      state.restore = null
      state.prevMainModel = null
      state.keptWritten = null
      state.cacheRecord = undefined
    }
    state.conversation = conversation
  }
  if (!config.restoreMainModel) return engineModel
  if (state.firstModel === null) {
    state.firstModel = engineModel
    let kept: { model?: string; base?: string } | null = null
    try {
      kept = (await $.state.get(PREV_MAIN_MODEL)).value ?? null
    } catch {
      kept = null
    }
    state.restore = restoredMainModel(kept, engineModel, config.policy)
    if (config.logDecisions) {
      const resumed = aliasOfModel(engineModel, config.policy)
      if (state.restore) {
        say($, config, restoredModelText(resumed, aliasOfModel(state.restore, config.policy), config.locale), `resumed on ${engineModel}, the last turn's model; the session's own is ${state.restore}: turns run on it (restoreMainModel, D-025)`)
      }
    }
  } else if (state.restore && engineModel !== state.firstModel) {
    state.restore = null
  }
  return state.restore ?? engineModel
}
/** D-030: this conversation's cache record, from memory first, else as the last process left it. */
async function readCacheRecord($: EngineInterface, state: State): Promise<CacheRecord | null> {
  if (state.cacheRecord !== undefined) return state.cacheRecord
  try {
    state.cacheRecord = (await $.state.get(CACHE_RECORD)).value ?? null
  } catch {
    state.cacheRecord = null
  }
  return state.cacheRecord
}

/** D-030: this turn runs on the session's own model, so the refreshes start over. */
async function mainTurn($: EngineInterface, state: State): Promise<void> {
  const record = await readCacheRecord($, state)
  if (record?.refreshed) state.cacheRecord = { ...record, refreshed: 0 }
}

/**
 * D-030: sends the step on and notes which model's cache its request used.
 * Written to the conversation after the turn's last request, not on every
 * tool call.
 */
async function* tracked($: EngineInterface, state: State, stream: HookStream<TurnStepChunk, TurnStepResult>): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  const result = yield* stream
  if (!result?.usage) return result
  try {
    state.cacheRecord = recordCache(await readCacheRecord($, state), result.usage, await $.clock.now())
    if (result.toolUses.length === 0) await $.state.set(CACHE_RECORD, state.cacheRecord, { lasts: 'transcript' })
  } catch {
    // bookkeeping never touches the turn
  }
  return result
}
/** Whether a delegation hint is still the last word in the conversation: memory first, else the value kept with it. */
async function readPrevHintAway($: EngineInterface, state: State): Promise<boolean> {
  if (state.prevHintAway !== null) return state.prevHintAway
  try {
    const { value } = await $.state.get(PREV_HINT_AWAY)
    return value === true
  } catch {
    return false
  }
}
async function notePrevHintAway($: EngineInterface, state: State, away: boolean): Promise<void> {
  if (state.prevHintAway === away) return
  state.prevHintAway = away
  try {
    await $.state.set(PREV_HINT_AWAY, away, { lasts: 'transcript' })
  } catch {
    // a state write that fails never touches routing
  }
}
async function readOffer($: EngineInterface, state: State): Promise<string | null> {
  if (state.lastOffer) return state.lastOffer
  try {
    const rows = await $.session.messages()
    return Array.isArray(rows) ? lastAssistantTail(rows, OFFER_CHARS) : null
  } catch {
    return null
  }
}

/** Where the ledger lives: the option, else `stats.jsonl` in the plugin's data folder. Resolved once; null when neither is known. */
async function ledgerFile($: EngineInterface, config: Config, state: State): Promise<string | null> {
  if (state.ledgerFile !== '') return state.ledgerFile
  if (config.ledgerPath) {
    state.ledgerFile = config.ledgerPath
    return state.ledgerFile
  }
  const root = await dataRoot($)
  state.ledgerFile = root ? `${root}/stats.jsonl` : null
  return state.ledgerFile
}

/** Appends one row to the ledger (read, append, trim to LEDGER_MAX_LINES, write). Failures are logged once and never block. */
async function appendLedger($: EngineInterface, config: Config, state: State, row: LedgerRow): Promise<void> {
  const file = await ledgerFile($, config, state)
  if (!file) return
  try {
    // A file that exists but cannot be read (over 4 MiB, or another session is writing it) is
    // left alone: writing over it would replace every row with this one. The write is
    // conditional on the version read, so a row another session added meanwhile is read again.
    for (let attempt = 0; attempt < 3; attempt++) {
      let version: number | undefined
      let existing = ''
      if (await $.fs.exists(file)) {
        try {
          version = (await $.fs.stat(file)).version
        } catch {
          version = undefined
        }
        try {
          existing = await $.fs.read(file)
        } catch {
          return
        }
      } else {
        version = 0
      }
      const lines = existing ? existing.split('\n').filter((l) => l.trim()) : []
      lines.push(JSON.stringify(row))
      const kept = lines.length > LEDGER_MAX_LINES ? lines.slice(lines.length - LEDGER_MAX_LINES) : lines
      const text = kept.join('\n') + '\n'
      if (version === undefined) {
        await $.fs.write(file, text)
        return
      }
      const done = await $.fs.write(file, text, { ifVersion: version })
      if (done?.isSet !== false) return
    }
  } catch (error) {
    if (config.logDecisions) $.ui.log(`${TAG} ledger write failed (${String(error)}); stats off for this session`)
    state.ledgerFile = null
  }
}

/** A summary of the ledger for /jao stats: counts by kind and placement, hint rate, latency, mode split. */
async function ledgerSummary($: EngineInterface, config: Config, state: State): Promise<string> {
  const file = await ledgerFile($, config, state)
  if (!file) return `${TAG} no ledger location (set ledgerPath)`
  let text = ''
  try {
    if (await $.fs.exists(file)) text = await $.fs.read(file)
  } catch {
    return `${TAG} ledger unreadable: ${file}`
  }
  const rows: LedgerRow[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      rows.push(JSON.parse(line) as LedgerRow)
    } catch {
      // a torn line is skipped
    }
  }
  if (rows.length === 0) return `${TAG} ledger empty: ${file}`
  const count = (pick: (r: LedgerRow) => string | undefined) => {
    const c = new Map<string, number>()
    for (const r of rows) {
      const k = pick(r) ?? '-'
      c.set(k, (c.get(k) ?? 0) + 1)
    }
    return [...c.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')
  }
  const decided = rows.filter((r) => r.decided).length
  const hinted = rows.filter((r) => r.hinted).length
  const ms = rows.reduce((s, r) => s + (r.classifyMs || 0), 0) / rows.length
  const specs = new Set(rows.map((r) => r.specHash)).size
  return [
    `JAO ledger: ${rows.length} rows · ${file}`,
    `decided ${decided}/${rows.length} · hinted ${hinted} · mean classify ${Math.round(ms)} ms · question-set versions ${specs}`,
    `mode: ${count((r) => r.mode)}`,
    `kind: ${count((r) => r.kind)}`,
    `placement: ${count((r) => r.placement)}`,
    `role: ${count((r) => r.role ?? undefined)}`,
  ].join('\n')
}

/**
 * D-023. Starts the new session for a request the policy placed in `session`
 * and returns the notice for the dropped prompt; null when nothing was opened
 * (option off, not a clear shift, no session tool in this host, a refusal),
 * and the request then stays here with the usual recommendation.
 */
/**
 * D-023: only the person's own request is ever moved. The app also submits
 * prompts nobody typed (a started session's "finished a turn" note, a
 * reminder), and in the desktop app those carry the same origin as a typed
 * one, so the text is checked too: what the engine writes starts with a tag.
 */
function personTyped(e: { text: string; origin?: { kind?: string } }): boolean {
  const kind = e.origin?.kind
  if (kind !== undefined && kind !== 'composer' && kind !== 'bridge' && kind !== 'sdk') return false
  return isTypedRequest(e.text) // looks past the app's leading reminder blocks
}

async function openNewSession($: EngineInterface, config: Config, state: State, request: string, decision: Decision): Promise<string | null> {
  if (!config.autoNewSession || decision.placement !== 'session') return null
  const continuity = decision.raw.continuity
  if (continuity === null || continuity === undefined || continuity >= config.autoNewSessionBelow) return null
  if (state.sessionsOpened >= config.autoNewSessionMax) return null
  try {
    const tool = findSessionTool((await $.tool.list()).map((t) => t.name))
    if (!tool) return null
    const ran = await $.agent.call({ tool, input: sessionInput(request, config.locale) })
    if (!sessionStarted(ran)) {
      if (config.logDecisions) $.ui.log(`${TAG} new session not opened (${String(ran.deny ?? ran.text ?? '').slice(0, 120)}); the request stays here`)
      return null
    }
    state.sessionsOpened += 1
    return movedNotice(sessionTitle(request), config.locale, startedSessionId(ran.text))
  } catch (error) {
    if (config.logDecisions) $.ui.log(`${TAG} new session failed (${String(error)}); the request stays here`)
    return null
  }
}

function remember(state: State, entry: Remembered): void {
  state.recentDecisions.push(entry)
  if (state.recentDecisions.length > 8) state.recentDecisions.shift()
}

function statusText(config: Config, state: State, enabled: boolean): string {
  const p = config.policy
  const last = state.recentDecisions[state.recentDecisions.length - 1]
  return [
    `JAO ${PLUGIN_VERSION} (spec ${SPEC_VERSION}) · ${enabled ? 'on' : 'off'} · mode ${config.mode} · locale ${config.locale} · question set ${config.specHash}`,
    `backend: ${config.provider === 'typesafe' ? `typesafe ${config.url} (${config.jevModel}${config.classifySamples > 1 ? ` × ${config.classifySamples} samples` : ''})` : 'built-in classifier (advisory only)'}${state.breaker.open ? ' · BREAKER OPEN (passthrough; /jao on resets)' : ''}`,
    `tiers: fast=${p.tiers.fast} balanced=${p.tiers.balanced} deep=${p.tiers.deep} apex=${p.tiers.apex}${p.apexEnabled ? '' : ' (off)'}`,
    `switches: mainEffort=${config.routeMainEffort} mainModel=${config.routeMainModel} modelGuard=${config.policy.main.modelSwitchGuard === true} modelUp=${config.policy.main.modelSwitchUp === true} sticky=${config.policy.main.stickyModel === true} subagents=${config.routeSubagents} enforceRoster=${config.enforceRoster} hints=${config.injectHints} relay=${config.policy.handback.relayVerbatim === true} heavyOnly=${config.policy.modifiers.delegate?.baseRequiresHeavy === true} approval=${config.policy.approval?.sendOffer === true} delegateEffort=${config.policy.main.delegateEffort} proseEffortCap=${config.policy.main.proseEffortCap ?? 'off'} raiseOnlyDeep=${config.policy.main.raiseOnlyDeep === true} holdLower=${config.policy.main.holdLowerModel === true} keepMainCache=${config.policy.main.cacheRefresh?.enabled === true} minRouteProbability=${config.policy.thresholds.minRouteProbability ?? 'off'} contextWindow=${config.contextWindow}`,
    `session: ${state.child && !config.routeChildSessions ? 'child of another session · standing down (routeChildSessions)' : state.child ? 'child of another session · routed (routeChildSessions)' : state.launched ? `opened by another session${config.keepLaunchedModel ? ' · main model and effort kept as launched (keepLaunchedModel)' : ''}` : 'the person\'s own'}`,
    ...(state.restore ? [`main model: ${state.restore} (the engine resumed this session on ${state.firstModel}, the last turn's model; restoreMainModel)`] : []),
    `ledger: ${config.recordStats ? (state.ledgerFile || '(resolved on first write)') : 'off (recordStats)'}`,
    `extensions: render=${config.renderEnabled ? 'on' : 'off'} backend=${config.backendEnabled ? 'on' : 'off'} compaction=${config.compactWithJev ? 'tools' : 'off'}${config.compactByTopic ? '+topic' : ''}`,
    last ? `last: ${last.plain}` : 'last: none yet',
  ].join('\n')
}

/** The band's value for one decision: the labels the sentences read and the numbers line, nothing the user typed. */
function bandState(decision: Decision | null, shadow: boolean, ms: number, numbers: string, opened = false): BandState {
  const view: BandState['decision'] = decision && {
    kind: decision.kind,
    kindConf: decision.kindConf,
    advisory: decision.advisory,
    flags: { ...decision.flags },
    placement: decision.placement,
    role: decision.role,
    model: decision.model,
    effort: decision.effort,
    confirm: decision.confirm,
    ...(decision.unknownRole ? { unknownRole: decision.unknownRole } : {}),
    ...(opened ? { opened: true as const } : {}),
  }
  return { decision: view, shadow, ms: Math.round(ms), numbers }
}

/** Whether an agent type is one of the router's own: under this plugin's prefix, or named by a policy role. */
function isRoster(config: Config, type: string): boolean {
  return type.startsWith(ROSTER_PREFIX) || Object.values(config.policy.roles).some((r) => r.agent === type)
}

/** Records what the router did to an Agent call so its row can say so; a call without an id has no row to note. */
function noteAgent($: EngineInterface, state: State, id: string | undefined, note: AgentNote): void {
  if (!id) return
  state.agentNotes.set(id, note)
  redraw($)
}

const BACKEND_TOOL = 'jao_backend_scaffold'

/** `/jao render [md|html|json] [n]`: the nth most recent answer, laid out by the catalog (D-018). */
async function renderCommand($: EngineInterface, config: Config, state: State, args: readonly string[]): Promise<string> {
  const ko = config.locale === 'ko'
  if (!config.renderEnabled) return ko ? `${TAG} render 는 꺼져 있습니다 (옵션 renderEnabled)` : `${TAG} render is off (option renderEnabled)`
  const format = args.map((a) => a.toLowerCase()).find((a) => a === 'md' || a === 'html' || a === 'json') ?? 'md'
  const n = Math.max(1, Math.floor(Number(args.find((a) => /^\d+$/.test(a))) || 1))
  let source: string | null = null
  try {
    source = await nthAssistantText($, n)
  } catch {
    source = null
  }
  if (!source) return ko ? `${TAG} 렌더할 어시스턴트 답변이 없습니다` : `${TAG} no assistant answer to render`
  let jevNote = ''
  const result = await planRender(
    source,
    (jevState, questions) => jevAsk($, config, state, jevState, questions, config.extensionTimeoutMs),
    { locale: config.locale, minConfidence: config.renderMinConfidence, maxBlocks: config.renderMaxBlocks },
  )
  if (result.jevError) jevNote = ko ? ` · Jev 실패(${result.jevError}) — 원래 서식 그대로` : ` · Jev failed (${result.jevError}), original markup kept`
  const footer = ko
    ? `JAO render · 블록 ${result.blocks}개 중 Jev 가 ${result.decided}/${result.asked}개 표현 결정${jevNote}`
    : `JAO render · ${result.blocks} blocks, Jev decided ${result.decided} of ${result.asked}${jevNote}`
  if (format === 'json') return `\`\`\`json\n${JSON.stringify(result.spec, null, 2)}\n\`\`\`\n${footer}`
  if (format === 'html') {
    const dir = await dataDir($, config.renderDir, 'render')
    if (!dir) return ko ? `${TAG} HTML 을 저장할 위치를 알 수 없습니다 (옵션 renderDir)` : `${TAG} no place to save the HTML (option renderDir)`
    const file = `${dir}/render-${await $.clock.now()}.html`
    await $.fs.write(file, renderHtml(result.spec, config.locale))
    return ko ? `${footer}\n저장: ${file}` : `${footer}\nsaved: ${file}`
  }
  return `${renderMarkdown(result.spec, config.locale)}\n\n_${footer}_`
}

/** The tool's work: validate the model's spec, then write the four files (never over existing ones unless asked). */
async function scaffold($: EngineInterface, config: Config, input: Record<string, unknown>): Promise<string> {
  let spec: unknown = input.spec
  if (typeof spec === 'string') {
    try {
      spec = JSON.parse(spec)
    } catch (error) {
      return `✗ spec is not valid JSON: ${String(error)}`
    }
  }
  const errors = validateServiceSpec(spec)
  if (errors.length > 0) return `✗ the spec leaves the catalog — fix these and call again:\n${errors.slice(0, 20).map((x) => `- ${x}`).join('\n')}`
  if (input.dryRun === true) return '✓ the spec is valid (dry run, nothing written)'
  const dir = safeRelativeDir(input.dir)
  if (!dir) return '✗ dir must be a relative folder name such as services/triage (no "..", no drive, no hidden folder)'
  const files = generateFiles(spec, config.locale)
  if (input.overwrite !== true) {
    const taken: string[] = []
    for (const f of files) if (await $.fs.exists(`${dir}/${f.path}`)) taken.push(f.path)
    if (taken.length > 0) return `✗ ${dir} already has ${taken.join(', ')}; pass overwrite: true to replace them, or pick another dir`
  }
  for (const f of files) await $.fs.write(`${dir}/${f.path}`, f.content)
  return [
    `✓ wrote ${files.length} files to ${dir}/: ${files.map((f) => f.path).join(', ')}`,
    `Check it:  cd ${dir} && node --test      (the spec's examples against a fake Jev; no key, no network)`,
    `Run it:    TYPESAFE_API_KEY=… node server.mjs      (PORT sets the port; the questions are sent to api.typesafe.ai)`,
    'Change behaviour by editing decision-spec.json, not server.mjs.',
  ].join('\n')
}

/** `/jao backend [catalog|example|new <dir> [spec.json]]`. */
async function backendCommand($: EngineInterface, config: Config, args: readonly string[]): Promise<string> {
  const ko = config.locale === 'ko'
  if (!config.backendEnabled) return ko ? `${TAG} backend 는 꺼져 있습니다 (옵션 backendEnabled)` : `${TAG} backend is off (option backendEnabled)`
  const sub = (args[0] ?? 'catalog').toLowerCase()
  if (sub === 'example') return `\`\`\`json\n${JSON.stringify(EXAMPLE_SPEC, null, 2)}\n\`\`\``
  if (sub === 'new') {
    const dir = args[1]
    if (!dir) return `${TAG} usage: /jao backend new <dir> [spec.json]`
    let spec: unknown = EXAMPLE_SPEC
    if (args[2]) {
      try {
        spec = JSON.parse(await $.fs.read(args[2]))
      } catch (error) {
        return `${TAG} cannot read ${args[2]}: ${String(error)}`
      }
    }
    return scaffold($, config, { spec, dir })
  }
  return ko
    ? `JAO backend · 모델이 아래 형식의 결정 스펙을 쓰고 ${BACKEND_TOOL} 도구로 서비스를 만듭니다. 예시는 /jao backend example, 직접 만들려면 /jao backend new <폴더> [스펙.json]\n\n${SPEC_FORMAT}`
    : `JAO backend · the model writes a decision spec in this format and builds the service with the ${BACKEND_TOOL} tool. Example: /jao backend example; by hand: /jao backend new <dir> [spec.json]\n\n${SPEC_FORMAT}`
}

export const register: Register = (on, options) => {
  const config = readConfig(options)
  const pending = pendingDecisions()
  const state: State = {
    sessionsOpened: 0,
    child: null,
    launched: null,
    enabled: null,
    lastSamples: 1,
    announced: false,
    turnDecision: null,
    appliedTurnId: undefined,
    applied: null,
    recentDecisions: [],
    agentNotes: new Map(),
    subagentCache: new Map(),
    continuation: false,
    breaker: breaker(config.breakerLimit),
    ledgerFile: '',
    mainModel: null,
    prevMainModel: null,
    firstModel: null,
    restore: null,
    conversation: undefined,
    keptWritten: null,
    cacheRecord: undefined,
    prevHintAway: null,
    lastAnswers: null,
    lastOffer: null,
  }
  const active = config.mode === 'active'

  // --- /jao ----------------------------------------------------------------
  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'jao',
        description: 'JAO router: status, on, off, last decisions, stats, band; optional: render, backend',
        argumentHint: '[status|on|off|last|stats|band|render [md|html|json] [n]|backend [catalog|example|new <dir> [spec.json]]]',
      })
    } catch (error) {
      // An engine without command registration, or one that refuses the name,
      // still routes; say so once, since /jao would otherwise go to the model
      // as a prompt with no sign of why.
      if (config.logDecisions) $.ui.log(`${TAG} /jao is not available in this session: ${String(error)}`)
    }
    if (config.backendEnabled) {
      try {
        await $.tool.register({
          name: BACKEND_TOOL,
          title: 'Scaffold a Jev decision service',
          description:
            'Generate a zero-dependency Node backend whose branching is decided by Jev (TypeSafe System One: noul / choice / score answers). You write a JSON decision spec; this validates it against the catalog (errors come back for you to fix) and writes decision-spec.json, server.mjs, server.test.mjs and README.md into `dir`. Never write server code yourself for this: the spec is the program.\n\n' +
            SPEC_FORMAT,
          searchHint: 'backend api server triage routing guardrail moderation webhook decision Jev scaffold',
          whenToUse: 'The user asks for a backend, API or service that classifies, routes, screens or moderates requests with Jev.',
          inputSchema: {
            type: 'object',
            properties: {
              spec: { type: 'object', description: 'The decision spec (see the format in the tool description).' },
              dir: { type: 'string', description: 'Folder to write, relative to the working directory, e.g. services/triage.' },
              overwrite: { type: 'boolean', description: 'Replace files that already exist there. Default false.' },
              dryRun: { type: 'boolean', description: 'Validate only; write nothing.' },
            },
            required: ['spec', 'dir'],
          },
        })
      } catch (error) {
        if (config.logDecisions) $.ui.log(`${TAG} backend tool is not available in this session: ${String(error)}`)
      }
    }
    await announce($, config, state)
    return next(e)
  })

  on('command.run', { command: 'jao' }, async ($, e) => {
    const arg = e.args.trim().toLowerCase()
    const [verb, ...rest] = e.args.trim().split(/\s+/)
    if (verb?.toLowerCase() === 'render') return { text: await renderCommand($, config, state, rest) }
    if (verb?.toLowerCase() === 'backend') return { text: await backendCommand($, config, rest) }
    if (arg === 'on' || arg === 'off') {
      state.enabled = arg === 'on'
      if (arg === 'on') state.breaker.reset()
      await $.store.set('jao.enabled', state.enabled)
      redraw($)
      return { text: `${TAG} routing ${state.enabled ? 'on' : 'off'}${config.mode === 'off' ? ' (mode is off in options; nothing runs until it is active or shadow)' : ''}` }
    }
    if (arg === 'last') {
      return {
        text: state.recentDecisions.length
          ? state.recentDecisions.map((r) => `${r.plain} — ${r.numbers}`).join('\n')
          : config.locale === 'ko' ? 'JAO · 아직 결정이 없습니다' : 'JAO · no decisions yet',
      }
    }
    if (arg === 'band') {
      if (!config.showBand || config.mode === 'off') {
        return { text: `${TAG} the band is off in options (showBand${config.mode === 'off' ? ', mode' : ''})` }
      }
      const hidden = (await $.store.get(BAND_HIDDEN_KEY)) === true
      await setBandHidden($, !hidden)
      return { text: config.locale === 'ko' ? `JAO · 밴드 ${hidden ? '켬' : '숨김 (/jao band 로 다시 켬)'}` : `JAO · band ${hidden ? 'shown' : 'hidden (/jao band shows it again)'}` }
    }
    if (arg === 'stats') {
      return { text: await ledgerSummary($, config, state) }
    }
    return { text: statusText(config, state, await isEnabled($, config, state)) }
  })

  // --- D-019: the scaffold tool the model calls -------------------------------
  on('tool.run', { tool: 'mcp__jao-orchestrator__jao_backend_scaffold' }, async ($, e) => {
    if (!config.backendEnabled) return { deny: 'jao backend is off (backendEnabled)' }
    const input = ((e as unknown as { input?: Record<string, unknown> }).input ?? {}) as Record<string, unknown>
    const text = await scaffold($, config, input)
    return { result: { ok: !text.startsWith('✗') }, content: [{ type: 'text', text }] }
  })

  // --- D-020 / D-022: compaction by verdict instead of by summary ---------------
  // Two passes over the same transcript, each its own switch: first whole
  // segments that are off the session's field (compactByTopic), then single
  // tool calls and results that are stale (compactWithJev). Anything that goes
  // wrong hands the compaction back to the engine; with too small a saving the
  // engine summarises what the passes left.
  on('session.compact', async ($, e, next) => {
    // D-030: a compacted conversation is a new prefix, so no model has it cached any more
    if (config.mode !== 'off' && e.trigger !== 'precompute' && !e.agentId) {
      state.cacheRecord = null
      try {
        await $.state.set(CACHE_RECORD, null, { lasts: 'transcript' })
      } catch {
        // bookkeeping never touches the compaction
      }
    }
    // Only the main conversation's own compactions (manual /compact, the engine's
    // threshold, a plugin's); a precompute would spend Jev calls for a result the
    // conversation may not keep, and a subagent's transcript is not the person's.
    if (!(config.compactWithJev || config.compactByTopic) || e.trigger === 'precompute' || e.agentId) return next(e)
    if (!(await isEnabled($, config, state))) return next(e)
    const ko = config.locale === 'ko'
    const tell = (line: string) => {
      if (config.logDecisions) $.ui.log(`${TAG} ${line}`)
    }
    const hand = (why: string) => {
      tell(ko ? `${why} — 엔진 기본 요약으로 넘깁니다` : `${why} — using the built-in summary`)
      return next(e)
    }
    try {
      if (config.provider !== 'typesafe') return hand(ko ? '문맥 압축: TypeSafe 키가 없음' : 'compaction: no TypeSafe key')
      const started = await $.clock.now()
      const original = e.messages as unknown as CompactMessage[]
      let messages = original
      const lines: string[] = []

      if (config.compactByTopic) {
        const dir = config.topicArchive ? await dataDir($, config.topicArchiveDir, 'topics') : null
        const stamp = started
        const out = await topicPrune(
          messages,
          (jevState, questions) => jevAsk($, config, state, jevState, questions, config.extensionTimeoutMs * 3),
          async (segment, text) => {
            if (!config.topicArchive) return ''
            if (!dir) return null
            const file = `${dir}/${stamp}/${segment.id}.md`
            try {
              await $.fs.write(file, text)
              return file
            } catch {
              return null // a segment that cannot be saved is not dropped
            }
          },
          { dropThreshold: config.topicDropThreshold, keepRecentSegments: config.topicKeepRecentSegments, preserveRecentMessages: config.compactPreserveRecent, maxStateTokens: config.compactMaxStateTokens, maxRequestTokens: config.compactMaxRequestTokens, locale: config.locale, instruction: e.instructions },
        )
        const t = out.stats
        messages = out.messages
        // The archive does not grow without end: after a compaction that saved something, the oldest ones go.
        if (t.dropped > 0 && dir) await pruneArchives(dir, config.topicArchiveKeep, { list: (path) => $.fs.list(path), remove: (path) => $.fs.remove(path) })
        lines.push(
          ko
            ? `주제 압축: 구간 ${t.segments}개 중 유지 ${t.kept + t.pinned} · 제외 ${t.dropped}${t.archiveFailed ? ` · 원문 저장 실패로 유지 ${t.archiveFailed}` : ''}${t.unanswered ? ` · 미응답 ${t.unanswered}` : ''}${t.dropped > 0 && dir ? ` · 원문 ${dir}/${stamp}/` : ''}`
            : `topic: of ${t.segments} segments kept ${t.kept + t.pinned} · dropped ${t.dropped}${t.archiveFailed ? ` · kept ${t.archiveFailed} whose original could not be saved` : ''}${t.unanswered ? ` · unanswered ${t.unanswered}` : ''}${t.dropped > 0 && dir ? ` · originals in ${dir}/${stamp}/` : ''}`,
        )
      }
      if (config.compactWithJev) {
        const out = await compactMessages(messages, (jevState, questions) => jevAsk($, config, state, jevState, questions, config.extensionTimeoutMs * 3), {
          keepThreshold: config.compactKeepThreshold,
          preserveRecentMessages: config.compactPreserveRecent,
          maxStateTokens: config.compactMaxStateTokens,
          maxRequestTokens: config.compactMaxRequestTokens,
          truncateHeadChars: config.compactTruncateHead,
          locale: config.locale,
        })
        const s2 = out.stats
        messages = out.messages
        lines.push(
          ko
            ? `도구 호출 ${s2.calls}개 중 유지 ${s2.kept} · 앞부분만 ${s2.truncated} · 제거 ${s2.dropped}${s2.unanswered ? ` · 미응답 ${s2.unanswered}(그대로 둠)` : ''}`
            : `tools: of ${s2.calls} calls kept ${s2.kept} · head only ${s2.truncated} · dropped ${s2.dropped}${s2.unanswered ? ` · unanswered ${s2.unanswered} (left as is)` : ''}`,
        )
      }

      const before = sizeOf(original)
      const after = sizeOf(messages)
      const reduction = before > 0 ? (before - after) / before : 0
      const pct = Math.round(reduction * 100)
      const ms = (await $.clock.now()) - started
      // Too small a saving to stand in for the engine's compaction. What the passes removed is still
      // removed: the engine summarises the conversation without the off-topic segments.
      const changed = messages.length !== original.length || messages.some((m, i) => m !== original[i])
      if (reduction < config.compactMinReduction) {
        if (!changed) return hand(ko ? `문맥 압축: ${lines.join(' · ')} · 줄어든 양이 ${pct}% 로 기준(${Math.round(config.compactMinReduction * 100)}%) 미만` : `compaction: ${lines.join(' · ')} · only ${pct}% smaller (bar ${Math.round(config.compactMinReduction * 100)}%)`)
        tell(`${ko ? '문맥 압축(Jev)' : 'compaction (Jev)'}: ${lines.join(' · ')} · −${pct}% ${ko ? '— 기준 미만이라 남은 부분은 엔진이 요약합니다' : '— under the bar, the engine summarises what is left'}`)
        return next({ ...e, messages: messages as unknown as typeof e.messages })
      }
      tell(`${ko ? '문맥 압축(Jev)' : 'compaction (Jev)'}: ${lines.join(' · ')} · ${ko ? '약' : '~'} ${before.toLocaleString()} → ${after.toLocaleString()} ${ko ? '토큰' : 'tokens'} (−${pct}%) · ${(ms / 1000).toFixed(1)}s`)
      return { messages: detachKept(messages, e.trigger !== 'auto') as unknown as typeof e.messages }
    } catch (error) {
      return hand(ko ? `문맥 압축 실패(${String(error instanceof Error ? error.message : error)})` : `compaction failed (${String(error instanceof Error ? error.message : error)})`)
    }
  })

  // --- classify the prompt, decide, hint ----------------------------------
  on('prompt.submit', async ($, e, next) => {
    await announce($, config, state)
    if (!(await isEnabled($, config, state))) return next(e)
    // A prompt a hook beneath (or a UserPromptSubmit settings hook) drops starts no turn, so nothing
    // would take what was put for it and the next prompt's decision would be lost with it.
    const enter = async (ev: typeof e) => {
      const out = await next(ev)
      if (out && 'drop' in out) {
        pending.cancel()
        state.continuation = false
        state.lastAnswers = null
      }
      return out
    }
    // A delivery is not a request (D-017): a background task's notification,
    // an observer's report, or any prompt the person did not type (`isMeta`:
    // a subagent's report arrives that way in `claude -p`). Classifying it
    // spends a classifier call and routes the turn on the delivery's wording.
    // Delivered into a running turn it changes nothing; starting a turn of its
    // own, that turn continues the previous turn's model.
    if (!isRequestOrigin(e.origin?.kind) || e.isMeta) {
      if (joinsRunningTurn(e)) return next(e)
      state.lastAnswers = null
      state.continuation = true
      pending.put(null)
      return enter(e)
    }
    // A request typed while a turn is running joins that turn: it cannot start
    // one, so no turn.step would ever take() what we put for it. The stale entry
    // would make the next turn's take() report none (two waiting) and drop that
    // turn's decision. Leave it unclassified, like a delivery.
    if (joinsRunningTurn(e)) return next(e)
    // A slash command runs its own skill; an empty text has nothing to
    // classify. Neither is routed, and the null put keeps an earlier prompt's
    // decision from reaching them.
    // What the person typed: the app's own reminder blocks in front of it are not part of the request.
    const request = stripReminders(e.text)
    if (e.command || !request.trim() || bareCommand(request)) {
      state.lastAnswers = null
      pending.put(null)
      return enter(e)
    }
    // D-024: a session another session opened starts with that session's brief,
    // which nobody typed here. The launcher chose this session's model and what
    // it is for: the brief is not classified, and the turn runs as launched.
    // JAO's own autoNewSession brief is the person's request moved here, and is
    // routed like one.
    if (isLauncherBrief(request) && !isOwnBrief(request)) {
      await noteLaunched($, state)
      state.lastAnswers = null
      pending.put(null)
      if (config.logDecisions) {
        const ko = config.locale === 'ko'
        const plain = config.keepLaunchedModel
          ? ko ? 'JAO · 다른 세션이 연 세션 — 첫 지시는 분류하지 않고, 이 세션의 모델·추론은 바꾸지 않습니다' : 'JAO · opened by another session — its brief is not classified, and this session\'s model and effort are left as launched'
          : ko ? 'JAO · 다른 세션이 연 세션 — 첫 지시는 분류하지 않습니다' : 'JAO · opened by another session — its brief is not classified'
        say($, config, plain, `launcher brief: not classified; main model and effort kept as launched${config.keepLaunchedModel ? '' : ' for this turn only (keepLaunchedModel off)'}`)
      }
      return enter(e)
    }

    const startedAt = await $.clock.now()
    const recent = await readRecent($, config)
    // D-011: a short approval ("네, 시작") is about what the assistant proposed; send that proposal along.
    const offer =
      config.policy.approval?.sendOffer && isApproval(request, config.intents.approval_cues ?? [], config.policy.approval.maxChars)
        ? await readOffer($, state)
        : null
    const answers = await classify($, config, state, request, recent, offer)
    const decision = answers ? decide(answers, config.policy, { mainModel: state.mainModel }) : null
    const ms = (await $.clock.now()) - startedAt

    // In shadow mode the decision is recorded and logged but never applied:
    // the turn runs as the engine built it.
    // D-023: a request on another subject goes to a session of its own, and never enters this one.
    const moved = active && decision && personTyped(e) && !isLauncherBrief(request) ? await openNewSession($, config, state, request, decision) : null
    state.lastAnswers = active && !moved ? answers : null
    if (!moved) pending.put(active ? decision : null)
    const technical = `${describeDecision(decision, ms)}${active ? '' : ' · shadow'}${offer !== null ? ' · offer' : ''}`
    // The line says what happened: a session that was opened is not "suggested".
    const shown = decision && moved ? { ...decision, opened: true as const } : decision
    const plain = plainDecision(shown, ms, { locale: config.locale, shadow: !active, provider: config.provider })
    const numbers = decision ? summaryLine(decision) : describeDecision(null, null)
    remember(state, { plain, numbers })
    if (config.logDecisions) {
      if (config.logStyle === 'both') {
        $.ui.log(plain)
        $.ui.log(`  ${numbers}`)
      } else {
        say($, config, plain, technical)
      }
    }
    try {
      await update($, band, () => bandState(decision, !active, ms, numbers, moved !== null))
    } catch {
      // the band is a display; a state write that fails never touches routing
    }

    // A delegation hint stays in the conversation; the next request that is to
    // be handled here says so, or the model keeps delegating (D-017).
    if (moved) {
      if (config.recordStats) {
        await appendLedger($, config, state, ledgerRow({
          now: startedAt, mode: config.mode, provider: config.provider, specHash: config.specHash,
          policyVersion: config.policy.version, prompt: request, recent: recent.length, classifyMs: ms, decision, hinted: false, offer: offer !== null,
          answers, samples: answers ? state.lastSamples : undefined,
        }))
      }
      return { drop: moved }
    }
    const afterDelegate = active && config.injectHints && decision?.placement === 'inline' ? await readPrevHintAway($, state) : false
    const hint = active && decision && config.injectHints ? hintText(decision, config.locale, config.policy, config.hintInline, afterDelegate) : null
    if (active && config.injectHints) await notePrevHintAway($, state, decision ? decision.placement !== 'inline' : state.prevHintAway === true)
    if (config.recordStats) {
      await appendLedger($, config, state, ledgerRow({
        now: startedAt, mode: config.mode, provider: config.provider, specHash: config.specHash,
        policyVersion: config.policy.version, prompt: request, recent: recent.length, classifyMs: ms, decision, hinted: hint !== null, offer: offer !== null,
        answers, samples: answers ? state.lastSamples : undefined,
      }))
    }
    if (!decision) return enter(e)
    return enter(hint ? { ...e, context: [...(e.context ?? []), hint] } : e)
  })

  // --- the main loop's effort for the turn ---------------------------------
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    // `mode: off` and a child session the router stands down in: nothing is read, written or changed.
    if (config.mode === 'off' || (await standsDown($, config, state))) return yield* next(e)

    // Every request after the first reuses what the turn settled on, so the
    // effort does not change under the turn's own tool loop. The one exception
    // is a step that keeps the session model's cache within reach (§5 10d).
    if (e.index > 0 && e.turnId === state.appliedTurnId) {
      const applied = state.applied ? { ...e, ...state.applied } : e
      const record = state.applied?.model ? await readCacheRecord($, state) : null
      if (record && state.mainModel && refreshesMainCache(record, state.mainModel, state.applied?.model, await $.clock.now(), config.policy)) {
        state.cacheRecord = { ...record, refreshed: record.refreshed + 1 }
        if (config.logDecisions && config.logStyle !== 'plain') say($, config, '', `main loop → one step on ${state.mainModel} to keep its prompt cache (§5 10d)`)
        return yield* tracked($, state, next({ ...applied, model: state.mainModel }))
      }
      return yield* tracked($, state, next(applied))
    }

    // `/jao off` and shadow mode route nothing: no decision, no continued or kept lower model. What is
    // left for them is D-025 alone, a resumed session getting its own model back (the engine's ratchet
    // is not something the person switched off).
    const taken = pending.take()
    const routing = active && (await isEnabled($, config, state))
    const decision = routing ? taken : null
    const continuation = routing && state.continuation
    state.continuation = false
    if (state.appliedTurnId !== e.turnId) {
      state.lastOffer = null
      state.subagentCache.clear() // a call that never spawned must not set a later turn's model
    }
    state.appliedTurnId = e.turnId
    state.applied = null
    state.turnDecision = decision
    while (state.agentNotes.size > AGENT_NOTES_MAX) {
      const oldest = state.agentNotes.keys().next().value
      if (oldest === undefined) break
      state.agentNotes.delete(oldest)
    }
    const routes = config.policy.main.routeModel
    const sticky = routing && routes && config.policy.main.stickyModel === true
    // D-024: in a session another session opened, the launcher's model and effort stand for every turn.
    if (config.keepLaunchedModel && (await readLaunched($, state))) {
      if (e.model) state.mainModel = e.model
      state.lastAnswers = null
      await notePrevMainModel($, state, e.model ?? null, e.model ?? null, routes)
      return yield* tracked($, state, next(e))
    }
    // D-025: the session's own model. The engine's, unless it resumed the conversation on the last turn's.
    const main = await sessionModel($, config, state, e.model)
    if (main) state.mainModel = main
    // A turn that changes nothing still names the session's own model when the engine's is not it.
    const own = state.restore
    if (!decision) {
      // §5 10b (D-015): an undecided turn right after a switch-down keeps the lower model
      // instead of returning to the main's and rewriting its whole cache.
      const prev = sticky || continuation ? await readPrevMainModel($, state) : null
      const keep = continuation
        ? continuedMainModel({ mainModel: main, prevMainModel: prev }, config.policy)
        : stickyMainModel(state.lastAnswers, { mainModel: main, prevMainModel: prev }, config.policy)
      state.lastAnswers = null
      const model = keep ?? own
      if (!model) {
        await notePrevMainModel($, state, main ?? null, main ?? null, routes)
        await mainTurn($, state)
        return yield* tracked($, state, next(e))
      }
      state.applied = { model }
      await notePrevMainModel($, state, model, main ?? null, routes)
      if (keep && config.logDecisions) {
        say($, config, mainLoopText({ model: keep }, config.locale), `main loop → model ${keep} (${continuation ? "a notification turn continues the previous turn's model, D-017" : "undecided turn keeps the previous turn's model, §5 10b"})`)
      }
      if (!keep) await mainTurn($, state)
      return yield* tracked($, state, next({ ...e, model }))
    }
    state.lastAnswers = null

    const change: { model?: string; effort?: Effort } = {}
    const effort = mainEffortFor(decision, { mainEffort: e.effort }, config.policy)
    if (effort) change.effort = effort
    // §5 10a: the main model for this turn (routeMainModel; the D-013 guard keeps hard turns on the user's model, D-025 raises a turn that needs more)
    const held = config.policy.main.holdLowerModel === true ? await readPrevMainModel($, state) : null
    const model = mainModelFor(decision, { mainModel: main, mainEffort: e.effort, prevMainModel: held }, config.policy)
    if (model) change.model = model
    const applied = own && !change.model ? { ...change, model: own } : change
    state.applied = Object.keys(applied).length > 0 ? applied : null
    await notePrevMainModel($, state, applied.model ?? main ?? null, main ?? null, routes)
    if (config.logDecisions) {
      $.ui.status(config.logStyle === 'technical' ? describeStatus(decision, effort) : plainStatus(decision, effort, config.locale))
    }
    if (Object.keys(change).length > 0 && config.logDecisions) {
      const what = [change.model && `model ${change.model}`, change.effort && `effort ${change.effort}`]
        .filter(Boolean)
        .join(', ')
      // The decision line already says "(추론 high)" for a turn that stays here;
      // an effort change that only repeats it is not said twice. The numbers
      // line still has everything.
      const shown = { ...change }
      if (decision.placement === 'inline' && change.effort === decision.effort) delete shown.effort
      const technical = `main loop → ${what} (${decision.kind}, ${decision.placement})`
      if (Object.keys(shown).length > 0) say($, config, mainLoopText(shown, config.locale), technical)
      else if (config.logStyle !== 'plain') say($, config, '', technical)
    }
    if (!model) await mainTurn($, state)
    return yield* tracked($, state, next(state.applied ? { ...e, ...state.applied } : e))
  })

  // --- the desktop wrap-up question: what the user's next short approval will refer to (D-011)
  on('tool.call', { tool: WRAP_UP_TOOL }, async (_$, e, next) => {
    const ev = e as unknown as { ask?: unknown; actions?: unknown; input?: { ask?: unknown; actions?: unknown } }
    const ask = typeof ev.ask === 'string' ? ev.ask : typeof ev.input?.ask === 'string' ? ev.input.ask : ''
    if (ask.trim()) {
      const actions = (Array.isArray(ev.actions) ? ev.actions : Array.isArray(ev.input?.actions) ? ev.input.actions : []) as { label?: unknown }[]
      const labels = actions.map((a) => (typeof a?.label === 'string' ? a.label : '')).filter(Boolean)
      state.lastOffer = `${ask.trim()}${labels.length ? ` (${labels.join(' / ')})` : ''}`.slice(0, OFFER_CHARS)
    }
    return next(e)
  })

  // --- subagents: roster roles only (D-016) ----------------------------------
  // Roster = the agents the policy's roles name (a domain pack may add its
  // own), plus anything under this plugin's prefix. Every other agent — a
  // built-in, the person's own, another plugin's — is not the router's: its
  // definition's model and effort, and its caller's, stand.
  //
  // The call's input is read, never rewritten: auto mode refuses a call whose
  // input a hook changed after the model wrote it. The hint tells the main
  // model which model and effort to write; the model is then set at the spawn,
  // which takes a full model id too. Effort has no spawn field, so a call that
  // leaves it out runs at the roster agent's own default.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (e.tool !== 'Agent' || !config.routeSubagents || !active) return next(e)
    // The decision is the main loop's, for the agent it named: a call from inside a subagent, or
    // for another roster agent, runs on that agent's own definition.
    if (e.agentId || e.subagent_type === 'fork') return next(e)
    const turn = state.turnDecision
    if (!isRoster(config, e.subagent_type ?? '') || !turn || !turn.role || turn.advisory) return next(e)
    if (turn.agent !== e.subagent_type) return next(e)
    if (!(await isEnabled($, config, state))) return next(e)
    // With enforceRoster off, a model the main model chose is kept.
    const model = config.enforceRoster || !e.model ? turn.model : e.model
    state.subagentCache.set(e.prompt, model)
    noteAgent($, state, e.tool_use_id, { what: 'applied', role: turn.role, model, effort: e.effort })
    return next(e)
  })

  // --- D-024: a child session that the router stands down in has none of its footprint ---
  // The roster agents are not offered there (an agent already running still
  // resumes) and the protocol skill reads as one line, so the launcher's own
  // instructions are the only ones in that session.
  on('agent.offer', async ($, e, next) => {
    if (!e.agent.startsWith(ROSTER_PREFIX) || e.agentId) return next(e)
    if (config.mode === 'off' || !(await standsDown($, config, state))) return next(e)
    return { isOffered: false }
  })

  on('skill.prompt', async ($, e, next) => {
    if (!/(^|:)jao-protocol$/.test(e.skill)) return next(e)
    if (config.mode === 'off' || !(await standsDown($, config, state))) return next(e)
    return {
      text:
        config.locale === 'ko'
          ? 'JAO 는 이 세션에서 물러나 있습니다(다른 세션이 띄운 세션, D-024). 이 세션을 띄운 쪽의 지시와 프로젝트 지침만 따르고, JAO 의 위임·핸드백 규칙은 적용하지 마세요.'
          : 'JAO is standing down in this session (another session started it, D-024). Follow only the launcher\'s instructions and the project\'s; do not apply JAO\'s delegation or handback rules.',
    }
  })

  // --- the band above the prompt: the last decision in words ---------------
  // Fail-open like everything here: a tree that cannot be built is the
  // engine's own band (none), never a broken prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey || !config.showBand || config.mode === 'off') return next(e)
    let tree: RenderNode | null | undefined = null
    try {
      if ((await $.store.get(BAND_HIDDEN_KEY)) !== true) {
        const { Box, Text, Button } = $.ui.resolve(e)
        if (!(await isEnabled($, config, state))) {
          tree = (
            <Box>
              <Text dimColor>{(await standsDown($, config, state)) ? standDownText(PLUGIN_VERSION, config.locale) : offText(config.locale)}</Text>
            </Box>
          )
        } else {
          const ko = config.locale === 'ko'
          const last = await read($, band)
          const showNumbers = await read($, bandNumbers)
          const head = last
            ? bandText(last.decision, config.locale, last.shadow)
            : readyText({ version: PLUGIN_VERSION, provider: config.provider, mode: config.mode }, config.locale)
          const d = last?.decision ?? null
          // Theme keys, so the band follows the person's theme: `warning` for a
          // risky action that waits for a yes, `suggestion` for work that left
          // this conversation, dim for what stayed.
          const color = d && !last?.shadow ? (d.confirm ? 'warning' : d.placement === 'inline' ? undefined : 'suggestion') : undefined
          const line = (
            <Box>
              <Text color={color} dimColor={color === undefined}>{head}</Text>
              <Text> </Text>
              <Button key="numbers" label={ko ? '숫자' : 'numbers'} dimColor onPress={() => update($, bandNumbers, (n) => !n)} />
              <Text> </Text>
              <Button key="hide" label={ko ? '숨기기' : 'hide'} dimColor onPress={() => setBandHidden($, true)} />
            </Box>
          )
          tree =
            showNumbers && last ? (
              <Box flexDirection="column">
                {line}
                <Text dimColor>{last.numbers}</Text>
              </Box>
            ) : (
              line
            )
        }
      }
    } catch {
      tree = null
    }
    return tree ?? next(e)
  })

  // --- an Agent call's row: what the router did to it ----------------------
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.props.tool !== 'Agent') return next(e)
    const note = state.agentNotes.get(e.props.tool_use_id)
    if (!note) return next(e)
    const row = await next(e)
    try {
      const { Box, Text } = $.ui.resolve(e)
      return (
        <Box flexDirection="column">
          {row}
          <Text dimColor>{agentNoteText(note, config.locale)}</Text>
        </Box>
      )
    } catch {
      return row
    }
  })

  // The spawn of a roster Agent call noted above: set the decision's model.
  // Spawns of any other agent, and spawns no noted call made (a workflow's
  // agent(), another plugin's $.agent.spawn), are left as they are. A fork
  // inherits its parent's model; a resume keeps the one it started on.
  on('agent.spawn', async ($, e, next) => {
    if (!config.routeSubagents || !active || e.fork || e.resume || e.parentAgentId) return next(e)
    const model = state.subagentCache.get(e.prompt)
    if (model === undefined || !isRoster(config, e.subagentType)) return next(e)
    state.subagentCache.delete(e.prompt)
    if (e.model === model || !(await isEnabled($, config, state))) return next(e)
    if (e.model && config.logDecisions) {
      say($, config, agentNoteText({ what: 'applied', model }, config.locale), `${e.subagentType} → ${model} (decision for this turn; the call asked for ${e.model})`)
    }
    return next({ ...e, model })
  })
}
