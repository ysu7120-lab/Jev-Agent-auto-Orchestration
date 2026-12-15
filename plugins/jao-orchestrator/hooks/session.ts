/**
 * jao-orchestrator — D-023: open the new session instead of suggesting it.
 *
 * With `autoNewSession` on, a request the policy places in `session` (a
 * substantial task on another subject, §5 step 6) is not answered here and
 * not met with "please open a new session": the plugin starts that session
 * itself, with the request as its task, and the prompt does not enter this
 * conversation at all (so it does not take up this conversation's context).
 *
 * The session is started through the host's own tool (the desktop app's
 * `start_session`); this plugin has no way to open one by itself. Where no
 * such tool is present, or the call is refused, nothing changes: the request
 * stays here with the usual recommendation.
 */

/**
 * The desktop app's tool that starts a session, by its exact name: the request
 * is the person's own words, so it goes to no other tool that happens to share
 * a name. Null where the host has none.
 */
export const SESSION_TOOL = 'mcp__ccd_session__start_session'
export function findSessionTool(names: readonly string[]): string | null {
  return names.includes(SESSION_TOOL) ? SESSION_TOOL : null
}

/** A one-line title of at most `max` characters, cut at a character boundary. */
export function sessionTitle(request: string, max = 48): string {
  const line = request.replace(/\s+/g, ' ').trim()
  const chars = [...line]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line
}

/**
 * The input of `start_session` for a request: the request itself as the brief,
 * a fresh context (the old conversation is what the request is NOT about),
 * and the standing instruction the person gave by turning the option on.
 */
export function sessionInput(request: string, locale: 'ko' | 'en'): Record<string, unknown> {
  const ko = locale === 'ko'
  const background = ko
    ? '사용자가 다른 작업을 하던 대화에서 주제가 바뀐 요청을 보냈다. JAO 의 autoNewSession 옵션(사용자가 켠 설정)이 이 요청을 새 세션으로 옮겼다. 이전 대화와는 무관하므로 요청 원문을 처음부터 끝까지 이 세션에서 처리하고, 이전 대화의 내용을 가정하지 않는다.'
    : 'The user sent a request on a new subject in a conversation about other work. The JAO autoNewSession option (turned on by the user) moved it to this session. It is unrelated to the earlier conversation: handle the request below from start to finish here, and assume nothing from that conversation.'
  return {
    initiation: 'user_asked',
    title: sessionTitle(request),
    prompt: request,
    background,
    context: 'fresh',
  }
}

/** What the person is told in place of the dropped prompt. */
export function movedNotice(title: string, locale: 'ko' | 'en'): string {
  return locale === 'ko'
    ? `JAO: 주제가 바뀐 요청이라 새 세션으로 옮겼습니다 — "${title}". 이 대화에는 남기지 않았습니다. 여기서 계속하려면 autoNewSession 옵션을 끄고 다시 보내세요.`
    : `JAO: this request is on a new subject, so it was moved to a new session — "${title}". It was not added to this conversation. To keep it here, turn autoNewSession off and send it again.`
}

/** The tool's answer as the plugin reads it: a refusal is a `deny`, or text that says the call did not start anything. */
export function sessionStarted(result: { deny?: unknown; text?: unknown } | null | undefined): boolean {
  if (!result || result.deny !== undefined) return false
  const text = typeof result.text === 'string' ? result.text : ''
  return !/refused|not (?:available|allowed|started)|failed|error|거부|실패/i.test(text)
}
