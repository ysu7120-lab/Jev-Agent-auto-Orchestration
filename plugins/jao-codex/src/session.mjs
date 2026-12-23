// The protocol side: what JAO reads and changes between the Codex TUI and `codex app-server`.
// Transport-free, so it is testable with plain objects.
import { policy as P } from './core.mjs'
import { routeTurn } from './route.mjs'

const textOf = (input) =>
  (Array.isArray(input) ? input : [])
    .filter((i) => i?.type === 'text' && typeof i.text === 'string')
    .map((i) => i.text)
    .join('\n')
    .trim()

export function createSession({ config, store, toServer, toClient, log = () => {}, deps = {} }) {
  const threads = new Map()
  const pending = new Map() // client request id → method
  const own = new Map() // our request id → resolve
  const defaults = new Map() // model → default effort
  let seq = 0
  let configEffort = null

  const request = (method, params) =>
    new Promise((resolve) => {
      const id = `jao:${++seq}`
      const timer = setTimeout(() => (own.delete(id), resolve({ error: { message: 'timeout' } })), 5000)
      own.set(id, (message) => (clearTimeout(timer), resolve(message)))
      toServer({ id, method, params })
    })

  async function learnDefaults() {
    if (defaults.size > 0) return
    const [models, settings] = await Promise.all([request('model/list', {}), request('config/read', {})])
    for (const m of models.result?.data ?? []) defaults.set(m.model ?? m.id, m.defaultReasoningEffort)
    configEffort = settings.result?.config?.model_reasoning_effort ?? null
  }

  /** The effort to name on a turn: an unnamed one would keep the previous turn's routed effort. */
  const concrete = (model, effort) => effort ?? configEffort ?? defaults.get(model) ?? 'medium'

  function thread(id) {
    let t = threads.get(id)
    if (!t) {
      t = { base: { model: null, effort: null }, prev: null, applied: null, recent: [], lastReply: '', hintAway: false }
      threads.set(id, t)
    }
    return t
  }

  // Shown as a prompt hook's result: that lands in the transcript, where a `warning` hides behind a counter.
  const note = (threadId, message) => {
    const at = Date.now()
    toClient({
      method: 'hook/completed',
      params: {
        threadId,
        turnId: null,
        run: {
          id: `jao-${++seq}`, eventName: 'userPromptSubmit', handlerType: 'command', executionMode: 'sync', scope: 'turn',
          source: 'user', sourcePath: 'jao-codex', displayOrder: 0, status: 'completed', statusMessage: null,
          startedAt: at, completedAt: at, durationMs: 0, entries: [{ kind: 'warning', text: message }],
        },
      },
    })
  }

  /**
   * Codex reports a thread's model in several places (the thread itself, the
   * open response, the mode preset, thread/read and thread/list). Wherever it
   * is the one we routed the last turn to, the client gets the user's instead.
   */
  function unroute(id, holder, modelKey, effortKey) {
    const t = threads.get(id)
    const kept = t?.applied ? { base: { model: t.base.model, effort: t.shownEffort }, applied: t.applied } : t?.settled ? null : store.get(id)
    if (!holder || !kept?.applied || !kept.base?.model || holder[modelKey] !== kept.applied.model) return
    holder[modelKey] = kept.base.model
    if (effortKey in holder) holder[effortKey] = kept.base.effort ?? null
  }
  const unrouteThread = (thread) => thread?.id && unroute(thread.id, thread, 'model', 'reasoningEffort')

  /** A turn we do not route must not stay on the last routed model either. */
  function backToBase(t, params) {
    if (!t.applied || t.internal || params.parentTurnId || !t.base.model) return
    params.model ??= t.base.model
    params.effort ??= t.shownEffort
    t.applied = null
    t.settled = true
    store.set(params.threadId, { base: { model: t.base.model, effort: t.shownEffort }, applied: null })
  }

  async function onTurnStart(message) {
    const params = message.params
    const t = thread(params.threadId)
    // What the client names is the user's choice: it never learns about our overrides.
    if (params.model) {
      if (params.model !== t.base.model) t.base = { model: params.model, effort: params.effort ?? null }
      else if (params.effort) t.base.effort = params.effort
    } else if (params.effort) t.base.effort = params.effort
    // a plan/code mode preset carries its own model, which wins over `model` in the server
    const preset = params.collaborationMode?.settings
    if (preset?.model) t.base = { model: preset.model, effort: preset.reasoning_effort ?? t.base.effort }
    const text = textOf(params.input)
    // Work another thread started (a subagent's turn) is not the user's request.
    // Nor is an ephemeral thread's: the TUI opens those for its own chores (naming the conversation).
    if (t.internal || params.parentTurnId || !text || !t.base.model) {
      backToBase(t, params)
      return toServer(message)
    }

    await learnDefaults()
    const base = { model: t.base.model, effort: concrete(t.base.model, t.base.effort) }
    const routed = await routeTurn(config, { ...t, base }, P.stripReminders(text), deps)
    if (config.mode === 'active') {
      params.model = routed.model
      params.effort = routed.effort
      if (preset?.model) {
        preset.model = routed.model
        preset.reasoning_effort = routed.effort
      }
      t.applied = { model: routed.model, effort: routed.effort }
      t.shownEffort = base.effort
      t.prev = routed.model
      if (routed.decision) t.hintAway = routed.decision.placement !== 'inline'
      store.set(params.threadId, { base, applied: t.applied })
      if (routed.hint) {
        const injected = await request('thread/inject_items', {
          threadId: params.threadId,
          items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: routed.hint }] }],
        })
        if (injected.error) log('inject failed', injected.error)
      }
    }
    else backToBase(t, params)
    t.recent = [text.slice(0, 160), ...t.recent].slice(0, 8)
    log('turn', { thread: params.threadId, base, model: routed.model, effort: routed.effort, hinted: !!routed.hint, note: routed.note })
    if (routed.note) note(params.threadId, routed.note)
    toServer(message)
  }

  async function fromClient(message) {
    if (message.method && message.id !== undefined) pending.set(message.id, message.method)
    // method names only: what a TUI version actually sends is the first thing to check when routing is silent
    if (message.method) log('client', { method: message.method })
    try {
      if (message.method === 'turn/start') return await onTurnStart(message)
      // `/model` in the TUI: a settings write is the user's choice.
      if (message.method === 'thread/settings/update' && message.params?.threadId) {
        const t = thread(message.params.threadId)
        const preset = message.params.collaborationMode?.settings
        const model = message.params.model ?? preset?.model
        const effort = message.params.effort ?? preset?.reasoning_effort
        if (model) t.base = { model, effort: effort ?? (model === t.base.model ? t.base.effort : null) }
        else if (effort) t.base.effort = effort
        if (model || effort) {
          t.applied = null
          t.settled = true // the record of an earlier routed turn no longer applies
        }
      }
    } catch (error) {
      log('client message failed, passed through', { error: String(error?.stack ?? error) })
    }
    toServer(message)
  }

  /** thread/start, thread/resume, thread/fork: the response names the model the thread is on. */
  function onThreadOpened(method, result) {
    const id = result?.thread?.id
    if (!id || !result.model) return
    const t = thread(id)
    t.base = { model: result.model, effort: result.reasoningEffort ?? null }
    t.internal = result.thread.ephemeral === true
    const kept = method === 'thread/start' ? null : store.get(id)
    // Resumed on the model we had routed the last turn to: give the user's back.
    if (kept?.applied && result.model === kept.applied.model && kept.base?.model) {
      t.base = { ...kept.base }
      t.prev = kept.applied.model
      t.applied = kept.applied
      t.shownEffort = kept.base.effort ?? null
      unroute(id, result, 'model', 'reasoningEffort')
      unroute(id, result.collaborationMode?.settings, 'model', 'reasoning_effort')
    }
    const texts = []
    for (const turn of result.thread.turns ?? []) {
      for (const item of turn.items ?? []) {
        if (item.type === 'userMessage') texts.push(textOf(item.content))
        if (item.type === 'agentMessage') t.lastReply = item.text
      }
    }
    t.recent = P.recentFrom(texts.map((text) => ({ role: 'user', text })), 8, 160)
  }

  function fromServer(message) {
    if (typeof message.id === 'string' && own.has(message.id)) {
      const resolve = own.get(message.id)
      own.delete(message.id)
      return resolve(message)
    }
    try {
      if (message.id !== undefined && !message.method) {
        const method = pending.get(message.id)
        pending.delete(message.id)
        if (method === 'thread/start' || method === 'thread/resume' || method === 'thread/fork') onThreadOpened(method, message.result)
        unrouteThread(message.result?.thread)
        if (method === 'thread/list') for (const thread of message.result?.data ?? []) unrouteThread(thread)
      } else if (message.method === 'thread/settings/updated') {
        const { threadId, threadSettings } = message.params
        const t = threads.get(threadId)
        // Our override is per turn: the client keeps showing, and sending, the user's model.
        if (t?.applied && threadSettings?.model === t.applied.model && t.base.model) {
          threadSettings.model = t.base.model
          threadSettings.effort = t.shownEffort
          const preset = threadSettings.collaborationMode?.settings
          if (preset?.model) {
            preset.model = t.base.model
            preset.reasoning_effort = t.shownEffort
          }
        }
      } else if (message.method === 'item/completed' && message.params?.item?.type === 'agentMessage') {
        thread(message.params.threadId).lastReply = message.params.item.text ?? ''
      }
    } catch (error) {
      log('server message failed, passed through', { error: String(error?.stack ?? error) })
    }
    toClient(message)
  }

  return { fromClient, fromServer }
}
