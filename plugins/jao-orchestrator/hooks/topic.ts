/**
 * jao-orchestrator — topic-scoped compaction with Jev (D-022, option
 * `compactByTopic`, off by default).
 *
 * The engine compacts the whole conversation into one summary when it gets
 * long. That is broad in both directions: it rewrites what the current work
 * still depends on, and it carries the finished side topics along in the
 * summary for the rest of the session. This does the opposite. The
 * conversation is cut into *segments* — one per request the person typed,
 * with everything the assistant did for it — and Jev is asked, per segment,
 * whether it belongs to the session's subject at all. What does stays word for
 * word. What clearly does not is taken out of the conversation and put in a file:
 *
 *   s1  "배포 스크립트 고쳐줘"  …(assistant + 14 tool calls)   needed? no  → archived, stub left
 *   s2  "점심 메뉴 추천"        …                               needed? no  → archived, stub left
 *   s3  "배포 로그 분석"        …                               needed? yes → untouched
 *   s4  (current request)                                       pinned
 *
 * One `noul` question per segment, and it is deliberately coarse:
 *
 *   off_<id>   the segment is clearly about a different field from the one
 *              this session is mainly about (lunch, weather, stock prices in
 *              a coding session)
 *
 * Another task, another file, a general question or a decision in the same
 * field is *not* off: the aim is to clear what obviously does not belong, not
 * to trim the context finely. A segment is dropped only when the score reaches
 * `dropThreshold` (0.8); a missing answer keeps it. The person's own prompt of
 * a dropped segment stays (it is short, and it keeps the thread readable); the
 * assistant's replies and tool traffic — the bulk — become one stub message
 * that says how much was left out and where the original is. Nothing is
 * summarised, and a segment whose original could not be saved is not dropped.
 *
 * Pure: the transport and the file writing are arguments, so everything runs
 * under plain Node.
 */
import { estimateTokens, noulOf, packByCost } from './jev-ask'
import type { WireAnswers, WireQuestion } from './jev-ask'
import { isTypedMessage, sizeOf, typedText } from './compaction'
import type { CompactMessage, ToolResultLike, ToolUseLike } from './compaction'

export interface TopicOptions {
  /** A segment is dropped only when P(off the session's field) reaches this. */
  dropThreshold: number
  /** The newest N segments are never touched (the current topic's turns). */
  keepRecentSegments: number
  /** A segment that reaches into the newest N messages is never touched. */
  preserveRecentMessages: number
  maxStateTokens: number
  maxRequestTokens: number
  /** How many of the latest typed requests state the goal Jev judges against. */
  goalPrompts: number
  locale: 'ko' | 'en'
  /** Largest archive file per segment, in characters (the file write limit is 4 MiB). */
  archiveMaxChars: number
}

export const DEFAULT_TOPIC: TopicOptions = {
  dropThreshold: 0.8,
  keepRecentSegments: 2,
  preserveRecentMessages: 6,
  maxStateTokens: 25000,
  maxRequestTokens: 30000,
  goalPrompts: 3,
  locale: 'ko',
  archiveMaxChars: 1_500_000,
}

export interface Segment {
  /** s1, s2, … in conversation order. */
  id: string
  /** First message index (inclusive) and end (exclusive). */
  start: number
  end: number
  /** Index of the typed prompt that opens the segment; -1 for messages before the first prompt. */
  userIndex: number
  userText: string
  /** The last assistant text of the segment. */
  assistantTail: string
  /** One short line per tool call, at most TOOL_LINES of them. */
  tools: string[]
  toolCount: number
  messageCount: number
  tokens: number
  /** Why it is never touched; null when it is a candidate. */
  pinned: 'leading' | 'recent' | 'current' | 'in-flight' | 'nothing-to-drop' | null
}

const TOOL_LINES = 8

/** A message the person typed: the user role, with text, and not a tool-result carrier. */
export function isTypedPrompt(m: CompactMessage): boolean {
  return isTypedMessage(m)
}

function cut(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max)}…`
}

function toolLine(use: ToolUseLike): string {
  const first = Object.values(use.input ?? {}).find((v) => typeof v === 'string') as string | undefined
  return first ? `${use.tool} ${cut(first, 60)}` : use.tool
}

/** The conversation as segments, each opened by a typed prompt. Messages before the first prompt form a pinned leading segment. */
export function segmentsOf(messages: readonly CompactMessage[], opts: TopicOptions): Segment[] {
  const starts: number[] = []
  messages.forEach((m, i) => {
    if (isTypedPrompt(m)) starts.push(i)
  })
  if (starts.length === 0) return []
  const bounds: { start: number; end: number; userIndex: number }[] = []
  if ((starts[0] ?? 0) > 0) bounds.push({ start: 0, end: starts[0] ?? 0, userIndex: -1 })
  starts.forEach((s, k) => bounds.push({ start: s, end: starts[k + 1] ?? messages.length, userIndex: s }))

  const results = new Set<string>()
  for (const m of messages) for (const r of m.toolResults ?? []) results.add(r.tool_use_id)
  const recentFrom = messages.length - Math.max(0, opts.preserveRecentMessages)
  const lastCandidate = bounds.length - Math.max(1, opts.keepRecentSegments) - 1

  return bounds.map((b, index): Segment => {
    const slice = messages.slice(b.start, b.end)
    const tools: string[] = []
    let toolCount = 0
    let inFlight = false
    let tail = ''
    for (const m of slice) {
      if (m.role === 'assistant' && (m.text ?? '').trim() !== '') tail = m.text
      for (const use of m.toolUses ?? []) {
        toolCount += 1
        if (tools.length < TOOL_LINES) tools.push(toolLine(use))
        if (!results.has(use.tool_use_id) && typeof use.text !== 'string') inFlight = true
      }
    }
    let pinned: Segment['pinned'] = null
    if (b.userIndex < 0) pinned = 'leading'
    else if (index > lastCandidate) pinned = 'current'
    else if (b.end > recentFrom) pinned = 'recent'
    else if (inFlight) pinned = 'in-flight'
    else if (slice.length <= 1) pinned = 'nothing-to-drop'
    const userMessage = b.userIndex >= 0 ? messages[b.userIndex] : undefined
    const userText = userMessage ? typedText(userMessage) : ''
    return {
      id: `s${index + 1}`,
      start: b.start,
      end: b.end,
      userIndex: b.userIndex,
      userText,
      assistantTail: tail,
      tools,
      toolCount,
      messageCount: slice.length,
      tokens: sizeOf(slice),
      pinned,
    }
  })
}

// --- what Jev sees -----------------------------------------------------------------

export interface TopicState {
  context: string
  /** The current request(s), then any `/compact` instruction. */
  goal: string
  segments: {
    id: string
    request: string
    answer?: string
    tools?: string[]
    toolCount?: number
    messages: number
    tokens: number
    current?: true
  }[]
}

const CONTEXT: Record<'ko' | 'en', string> = {
  ko: '대화를 사용자 요청 단위(구간)로 나눈 목록이다. 각 구간은 사용자의 요청 하나와 그에 대한 어시스턴트의 작업이다. goal 은 사용자의 현재 요청이다.',
  en: "The conversation split into segments, one per request the user typed with the assistant's work on it. goal is the user's current request.",
}

interface Detail {
  request: number
  answer: number
  tools: number
}
const DETAILS: readonly Detail[] = [
  { request: 300, answer: 300, tools: TOOL_LINES },
  { request: 160, answer: 120, tools: 3 },
  { request: 80, answer: 0, tools: 0 },
]

function goalOf(messages: readonly CompactMessage[], extra: string | undefined, opts: TopicOptions): string {
  const prompts = messages.filter(isTypedPrompt).map((m) => cut(typedText(m), 600))
  const goal = prompts.slice(-Math.max(1, opts.goalPrompts)).join('\n---\n')
  return extra && extra.trim() ? `${goal}\n---\n${opts.locale === 'ko' ? '사용자 지시' : 'instruction'}: ${cut(extra, 400)}` : goal
}

/** The state at the first level of detail that fits `maxStateTokens`; throws when none does. */
export function fitTopicState(messages: readonly CompactMessage[], segments: readonly Segment[], extraGoal: string | undefined, opts: TopicOptions): { state: TopicState; tokens: number } {
  const goal = goalOf(messages, extraGoal, opts)
  let smallest = 0
  for (const d of DETAILS) {
    const state: TopicState = {
      context: CONTEXT[opts.locale],
      goal,
      segments: segments.map((s) => ({
        id: s.id,
        request: cut(s.userText, d.request),
        ...(d.answer > 0 && s.assistantTail ? { answer: cut(s.assistantTail, d.answer) } : {}),
        ...(d.tools > 0 && s.tools.length > 0 ? { tools: s.tools.slice(0, d.tools) } : {}),
        ...(s.toolCount > 0 ? { toolCount: s.toolCount } : {}),
        messages: s.messageCount,
        tokens: s.tokens,
        ...(s.pinned === 'current' ? { current: true as const } : {}),
      })),
    }
    const tokens = estimateTokens(JSON.stringify(state))
    smallest = tokens
    if (tokens <= opts.maxStateTokens) return { state, tokens }
  }
  throw new Error(`conversation outline too large for Jev: ${smallest} estimated tokens at the coarsest level (limit ${opts.maxStateTokens})`)
}

export function topicQuestions(segment: Segment, locale: 'ko' | 'en'): Record<string, WireQuestion> {
  const id = segment.id
  return {
    [`off_${id}`]:
      locale === 'ko'
        ? {
            type: 'noul',
            instructions: `구간 ${id} 의 요청은 이 세션에서 하고 있는 일과 상관없는 곁가지 질문인가?`,
            criteria: {
              true: '세션의 일과 분야가 다른 일상·잡담·생활 정보 질문이다. 예: 개발 세션 중의 점심 메뉴, 날씨, 주가.',
              false: '세션의 일과 같은 분야다. 다른 작업, 다른 파일, 그 분야의 일반 질문, 방침·도구 결정도 여기에 속한다.',
            },
          }
        : {
            type: 'noul',
            instructions: `Is the request of segment ${id} a side question that has nothing to do with the work of this session?`,
            criteria: {
              true: 'Everyday, small-talk or life-information question from a different field than the session. For example lunch, weather or stock prices in a coding session.',
              false: 'Same field as the session: another task, another file, a general question in that field, a policy or tooling decision.',
            },
          },
  }
}

function questionCost(segment: Segment): number {
  return estimateTokens(JSON.stringify(topicQuestions(segment, 'ko'))) + 8
}

export type TopicVerdict = { keep: boolean; score: number } | null

/** Dropped only when Jev is confident the segment is off the session's field; `score` is P(off). No answer, no verdict. */
export function topicVerdict(answers: WireAnswers, segment: Segment, threshold: number): TopicVerdict {
  const off = noulOf(answers, `off_${segment.id}`)
  if (off === undefined) return null
  return { keep: off < threshold, score: off }
}

// --- the stub and the archive ------------------------------------------------------------

export function stubText(segment: Segment, archivePath: string | null, locale: 'ko' | 'en'): string {
  const dropped = Math.max(0, segment.messageCount - 1)
  const tail = segment.assistantTail ? cut(segment.assistantTail, 120) : ''
  if (locale === 'ko') {
    return `[JAO 주제 압축] 위 요청에 이어진 어시스턴트 응답과 도구 호출(메시지 ${dropped}개, 약 ${segment.tokens.toLocaleString()}토큰)은 현재 주제와 무관해 대화에서 제외했습니다.${archivePath ? ` 원문은 ${archivePath} 에 있습니다.` : ''}${tail ? ` 마지막 응답 첫머리: "${tail}"` : ''}`
  }
  return `[JAO topic compaction] The assistant's replies and tool calls that followed the request above (${dropped} messages, ~${segment.tokens.toLocaleString()} tokens) were left out of the conversation as unrelated to the current topic.${archivePath ? ` The original is in ${archivePath}.` : ''}${tail ? ` Last reply began: "${tail}"` : ''}`
}

function useBlock(use: ToolUseLike): string {
  let input = ''
  try {
    input = JSON.stringify(use.input)
  } catch {
    input = String(use.input)
  }
  return `- tool \`${use.tool}\` ${input}${typeof use.text === 'string' ? `\n\n\`\`\`\n${use.text}\n\`\`\`` : ''}`
}

/** The removed messages, whole, as markdown; cut at `archiveMaxChars` with a note. */
export function archiveText(messages: readonly CompactMessage[], segment: Segment, opts: Pick<TopicOptions, 'archiveMaxChars' | 'locale'>): string {
  return buildArchive(messages, segment, opts).text
}

/** `archiveText` and how many messages the size limit left out of it: a segment with any is not dropped (its original would be nowhere). */
export function buildArchive(messages: readonly CompactMessage[], segment: Segment, opts: Pick<TopicOptions, 'archiveMaxChars' | 'locale'>): { text: string; omitted: number } {
  const head = opts.locale === 'ko' ? `# JAO 주제 압축 — 구간 ${segment.id}\n\n요청: ${cut(segment.userText, 200)}\n\n` : `# JAO topic compaction — segment ${segment.id}\n\nRequest: ${cut(segment.userText, 200)}\n\n`
  const parts: string[] = [head]
  let size = head.length
  let omitted = 0
  for (let i = segment.start; i < segment.end; i++) {
    if (i === segment.userIndex) continue
    const m = messages[i]
    if (!m) continue
    const results: string = (m.toolResults ?? []).map((r: ToolResultLike) => `- result${r.isError ? ' (error)' : ''}\n\n\`\`\`\n${r.text}\n\`\`\``).join('\n\n')
    const body = [m.text ?? '', ...(m.toolUses ?? []).map(useBlock), results].filter((x) => x !== '').join('\n\n')
    const block = `## ${m.role}\n\n${body}\n\n`
    if (size + block.length > opts.archiveMaxChars) {
      omitted += 1
      continue
    }
    parts.push(block)
    size += block.length
  }
  if (omitted > 0) parts.push(opts.locale === 'ko' ? `\n(… 크기 한도로 메시지 ${omitted}개는 이 파일에도 담지 못했습니다)\n` : `\n(… ${omitted} messages did not fit this file's size limit)\n`)
  return { text: parts.join(''), omitted }
}

/** The transcript with each dropped segment's assistant side replaced by one stub; the person's prompt and everything else are the same objects. */
export function applyTopicPrune<T extends CompactMessage>(messages: readonly T[], segments: readonly Segment[], dropped: ReadonlyMap<string, string | null>, locale: 'ko' | 'en'): T[] {
  const out: T[] = []
  let i = 0
  while (i < messages.length) {
    const seg = segments.find((s) => s.start === i && dropped.has(s.id))
    if (!seg) {
      const m = messages[i]
      if (m) out.push(m)
      i += 1
      continue
    }
    const prompt = messages[seg.userIndex]
    if (prompt) out.push(prompt)
    out.push({ role: 'assistant', text: stubText(seg, dropped.get(seg.id) ?? null, locale), toolUses: [] } as unknown as T)
    i = seg.end
  }
  return out
}

// --- the whole pass -------------------------------------------------------------------------

export interface TopicStats {
  segments: number
  /** Segments never touched (pinned). */
  pinned: number
  kept: number
  dropped: number
  /** Segments Jev left unanswered; kept. */
  unanswered: number
  /** Segments Jev would drop but whose original could not be saved; kept. */
  archiveFailed: number
  requests: number
  stateTokens: number
  tokensBefore: number
  tokensAfter: number
  reduction: number
}

export type TopicAsk = (state: TopicState, questions: Record<string, WireQuestion>) => Promise<WireAnswers>
/** Saves a segment's original and returns where; null when it could not be saved; '' when archiving is off. */
export type TopicArchive = (segment: Segment, text: string) => Promise<string | null>

export async function topicPrune<T extends CompactMessage>(
  messages: readonly T[],
  ask: TopicAsk,
  archive: TopicArchive,
  options: Partial<TopicOptions> & { instruction?: string } = {},
): Promise<{ messages: T[]; stats: TopicStats; dropped: string[] }> {
  const opts: TopicOptions = { ...DEFAULT_TOPIC, ...options }
  const segments = segmentsOf(messages, opts)
  const candidates = segments.filter((s) => s.pinned === null)
  const before = sizeOf(messages)
  const empty = (stateTokens = 0, requests = 0): { messages: T[]; stats: TopicStats; dropped: string[] } => ({
    messages: [...messages],
    dropped: [],
    stats: { segments: segments.length, pinned: segments.length - candidates.length, kept: 0, dropped: 0, unanswered: 0, archiveFailed: 0, requests, stateTokens, tokensBefore: before, tokensAfter: before, reduction: 0 },
  })
  if (candidates.length === 0) return empty()

  const fitted = fitTopicState(messages, segments, options.instruction, opts)
  const budget = opts.maxRequestTokens - fitted.tokens
  if (budget < Math.max(...candidates.map(questionCost))) throw new Error(`no room for questions beside a ${fitted.tokens}-token outline (request limit ${opts.maxRequestTokens})`)
  const groups = packByCost(candidates, questionCost, budget)
  const answered = await Promise.all(
    groups.map(async (group) => {
      const questions: Record<string, WireQuestion> = {}
      for (const s of group) Object.assign(questions, topicQuestions(s, opts.locale))
      return { group, answers: await ask(fitted.state, questions) }
    }),
  )
  let kept = 0
  let unanswered = 0
  const wantDrop: Segment[] = []
  for (const { group, answers } of answered) {
    for (const s of group) {
      const v = topicVerdict(answers, s, opts.dropThreshold)
      if (v === null) unanswered += 1
      else if (v.keep) kept += 1
      else wantDrop.push(s)
    }
  }
  const saved = await Promise.all(wantDrop.map(async (s) => {
    const built = buildArchive(messages, s, opts)
    const path = await archive(s, built.text)
    // Archiving on ('' means it is off) and the file could not hold every message: the segment stays,
    // like one whose file could not be written. The partial file says what it lacks.
    return { s, path: path !== '' && built.omitted > 0 ? null : path }
  }))
  const dropped = new Map<string, string | null>()
  let archiveFailed = 0
  for (const { s, path } of saved) {
    if (path === null) archiveFailed += 1
    else dropped.set(s.id, path === '' ? null : path)
  }
  const result = applyTopicPrune(messages, segments, dropped, opts.locale)
  const after = sizeOf(result)
  return {
    messages: result,
    dropped: [...dropped.keys()],
    stats: {
      segments: segments.length,
      pinned: segments.length - candidates.length,
      kept,
      dropped: dropped.size,
      unanswered,
      archiveFailed,
      requests: groups.length,
      stateTokens: fitted.tokens,
      tokensBefore: before,
      tokensAfter: after,
      reduction: before > 0 ? (before - after) / before : 0,
    },
  }
}

/** The two `$.fs` calls the archive clean-up needs; a test hands its own. */
export interface ArchiveFs {
  list: (path: string) => Promise<readonly { name: string; kind: string }[]>
  remove: (path: string) => Promise<unknown>
}

/**
 * Keeps the newest `keep` compactions of the archive folder and removes the
 * rest. One compaction that saved originals is one folder named by its time
 * (digits); the folders of all sessions share the archive folder, so `keep`
 * counts across sessions. Only the `sN.md` files the archive wrote are removed,
 * so a folder the person pointed the option at loses nothing else. A subfolder that still holds
 * something afterwards stays. `keep` 0 keeps everything. Never throws.
 */
export async function pruneArchives(dir: string, keep: number, fs: ArchiveFs): Promise<{ removed: number }> {
  if (!(keep > 0)) return { removed: 0 }
  let removed = 0
  try {
    const stamps = (await fs.list(dir)).filter((e) => e.kind === 'dir' && /^\d+$/.test(e.name)).map((e) => e.name)
    stamps.sort((a, b) => Number(a) - Number(b))
    for (const stamp of stamps.slice(0, Math.max(0, stamps.length - Math.floor(keep)))) {
      try {
        const folder = `${dir}/${stamp}`
        for (const f of await fs.list(folder)) {
          if (f.kind === 'file' && /^s\d+\.md$/.test(f.name)) await fs.remove(`${folder}/${f.name}`)
        }
        await fs.remove(folder) // rejects when something else is still in it: that folder stays
        removed += 1
      } catch {
        // left as it is; the next compaction tries again
      }
    }
  } catch {
    // no folder yet, or it cannot be listed
  }
  return { removed }
}
