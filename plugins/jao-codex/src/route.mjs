// One Codex turn: classify the request, decide with the shared policy, say what to change.
import { jev, policy as P } from './core.mjs'

export async function classify(config, request, recent, offer, fetchImpl = fetch) {
  const body = jev.requestBody(config.intents, config.model, request, recent, offer)
  const sample = async () => {
    const response = await fetchImpl(jev.endpoint(config.baseUrl), {
      method: 'POST',
      headers: jev.requestHeaders(config.apiKey),
      body,
      signal: AbortSignal.timeout(config.timeoutMs),
    })
    if (!response.ok) throw new Error(`jev responded ${response.status}`)
    const answers = jev.parseAnswers(await response.text())
    if (!answers) throw new Error('jev answered in an unexpected shape')
    return answers
  }
  const settled = await Promise.allSettled(Array.from({ length: config.samples }, sample))
  const answers = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value)
  if (answers.length === 0) throw new Error(settled[0].reason?.message ?? 'jev gave no answer')
  return jev.averageAnswers(answers)
}

/**
 * The delegation hint in Codex's terms: `spawn_agent` takes a model and an
 * effort but no role file, so the role's rules travel inside the message.
 */
export function codexHint(decision, config, afterDelegate) {
  const { policy, locale } = config
  if (decision.placement !== 'delegate' && decision.placement !== 'background') {
    if (decision.placement === 'session') {
      return locale === 'ko'
        ? `[JAO] ${P.summaryLine(decision)}\n배치: session — 주제가 바뀐 것으로 보입니다. 처리한 뒤, 다음부터는 /new 로 새 대화에서 하면 컨텍스트가 가벼워진다고 한 줄로만 권하세요.`
        : `[JAO] ${P.summaryLine(decision)}\nplacement: session — this looks like a new subject. Handle it, then add one line suggesting /new next time.`
    }
    return P.hintText(decision, locale, policy, false, afterDelegate)
  }
  const role = decision.role ?? 'worker'
  const purpose = policy.roles[role]?.purpose ?? ''
  const max = policy.handback.maxLines
  const call = `spawn_agent(task_name="jao_${role}", model="${decision.model}", reasoning_effort="${decision.effort}", fork_turns="none")`
  const head = `[JAO] ${P.summaryLine(decision)}`
  return locale === 'ko'
    ? `${head}\n배치: ${decision.placement} → ${role} (model=${decision.model}, effort=${decision.effort})\n지침: 메인 컨텍스트를 아끼기 위해 이 작업을 하위 에이전트에 맡기세요. ${call} 를 호출하고, message 에는 역할(${role}: ${purpose}), 목표, 꼭 필요한 맥락(파일은 경로로), 완료 기준을 담고 "${max}줄 이내로만 보고" 를 적습니다. 결과를 wait_agent 로 받아 ${max}줄 이내로 사용자에게 전달하세요. 위임이 부적절하면 이유를 한 줄로 밝히고 직접 처리하세요.`
    : `${head}\nplacement: ${decision.placement} → ${role} (model=${decision.model}, effort=${decision.effort})\nguidance: delegate to protect the main context. Call ${call}; the message states the role (${role}: ${purpose}), the goal, the context strictly needed (files as paths), the completion criteria, and "report in at most ${max} lines". Collect it with wait_agent and relay at most ${max} lines. If delegating is wrong, say why in one line and do it yourself.`
}

/**
 * `thread` is the proxy's memory of one conversation:
 * { base: {model, effort}, prev: model|null, recent: [], lastReply: '', hintAway: bool }
 * Returns { model, effort, hint, note } — what this turn should run with.
 * Fail-open: any problem leaves the user's own model and effort.
 */
export async function routeTurn(config, thread, request, deps = {}) {
  const base = thread.base
  const out = { model: base.model, effort: base.effort, hint: null, note: null, decision: null }
  if (config.mode === 'off' || !request || P.bareCommand(request)) return out
  if (!config.apiKey) return { ...out, note: 'JAO: TypeSafe 키가 없어 라우팅하지 않습니다' }

  const offer =
    config.policy.approval?.sendOffer && thread.lastReply && P.isApproval(request, config.intents.approval_cues ?? [], config.policy.approval.maxChars)
      ? thread.lastReply.slice(-300)
      : null
  let answers
  try {
    answers = await classify(config, request, thread.recent.slice(0, config.contextWindow), offer, deps.fetch)
  } catch (error) {
    return { ...out, note: `JAO: 분류 실패(${error.message}) — 그대로 실행` }
  }

  const current = { mainModel: base.model, mainEffort: base.effort, prevMainModel: thread.prev }
  const decision = P.decide(answers, config.policy, current)
  if (!decision) {
    const held = P.stickyMainModel(answers, current, config.policy)
    if (held && config.mode === 'active') return { ...out, model: held, note: `JAO: 판단 보류 — 직전 모델 ${held} 유지` }
    return { ...out, note: `JAO: 판단 보류(${answers.kind ?? '?'} ${answers.kindConf ?? '-'}) — ${base.model} 그대로` }
  }

  out.decision = decision
  const where = decision.placement === 'inline' ? '' : ` · ${decision.placement}→${decision.role ?? 'worker'} (${decision.model})`
  if (config.mode === 'shadow') return { ...out, note: `JAO(shadow): ${P.summaryLine(decision)}${where}` }

  out.model = P.mainModelFor(decision, current, config.policy) ?? base.model
  out.effort = P.mainEffortFor(decision, current, config.policy) ?? base.effort
  out.hint = codexHint(decision, config, thread.hintAway && decision.placement === 'inline')
  out.note = `JAO: ${decision.kind} → ${out.model} / ${out.effort}${where}`
  return out
}
