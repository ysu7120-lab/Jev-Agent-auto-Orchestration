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

/** The id the app gives a started session (`session_id: local_…`), or null. */
export function startedSessionId(text: unknown): string | null {
  return typeof text === 'string' ? (/session_id:\s*(local_[A-Za-z0-9-]+)/.exec(text)?.[1] ?? null) : null
}

/**
 * What the person is told in place of the dropped prompt. The app frames it as
 * a blocked prompt, so the first words say it is not an error, and the new
 * session's link follows (the app's own `claude://` form).
 */
export function movedNotice(title: string, locale: 'ko' | 'en', sessionId: string | null = null): string {
  const link = sessionId ? `claude://claude.ai/epitaxy/${sessionId}` : null
  return locale === 'ko'
    ? `JAO: 오류가 아닙니다. 주제가 바뀐 요청이라 새 세션으로 옮겼습니다 — "${title}". 이 대화에는 남기지 않았습니다.${link ? ` 열기: ${link}` : ' 사이드바에서 찾으세요.'} 여기서 계속하려면 autoNewSession 옵션을 끄고 다시 보내세요.`
    : `JAO: not an error. This request is on a new subject, so it was moved to a new session — "${title}". It was not added to this conversation.${link ? ` Open: ${link}` : ' Find it in the sidebar.'} To keep it here, turn autoNewSession off and send it again.`
}

/**
 * The tool's answer as the plugin reads it. Only the app's own confirmation
 * counts ("Started session … (session_id: local_…)"): a refusal, a proposal
 * card that waits for a click, or any other text means nothing was started,
 * and the request must then stay where it was typed.
 */
export function sessionStarted(result: { deny?: unknown; text?: unknown } | null | undefined): boolean {
  if (!result || result.deny !== undefined) return false
  const text = typeof result.text === 'string' ? result.text : ''
  return /^\s*Started session\b/.test(text) && /session_id:\s*local_/.test(text)
}
