// Settings: ~/.codex/jao/config.json (all optional), then the environment.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { generated } from './core.mjs'

export const dataDir = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'jao')

/** Codex models per tier, cheapest first. */
export const DEFAULT_TIERS = { fast: 'gpt-6-luna', balanced: 'gpt-6.2-sol', deep: 'gpt-6.2-astra', apex: 'gpt-6.3-astra' }

function readJson(path, fallback) {
  try {
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : fallback
  } catch {
    return fallback
  }
}

/** `TYPESAFE_API_KEY=…` from a .env file, never printed. */
function keyFromEnvFile(path) {
  try {
    const line = readFileSync(path, 'utf8').split(/\r?\n/).find((l) => /^\s*TYPESAFE_API_KEY\s*=/.test(l))
    return line ? line.slice(line.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '') : ''
  } catch {
    return ''
  }
}

export function loadConfig() {
  const file = readJson(join(dataDir(), 'config.json'), {})
  const { DEFAULT_POLICY, INTENTS } = generated
  const locale = (process.env.JAO_LOCALE || file.locale) === 'en' ? 'en' : 'ko'
  const mode = ['active', 'shadow', 'off'].includes(process.env.JAO_MODE || file.mode) ? process.env.JAO_MODE || file.mode : 'active'
  const envFile = process.env.JAO_ENV_FILE || file.envFile
  return {
    locale,
    mode,
    apiKey: process.env.TYPESAFE_API_KEY || file.typesafeApiKey || (envFile ? keyFromEnvFile(envFile) : ''),
    baseUrl: file.typesafeBaseUrl || '',
    model: file.typesafeModel || '',
    intents: INTENTS[locale],
    policy: {
      ...DEFAULT_POLICY,
      tiers: { ...DEFAULT_TIERS, ...file.tiers },
      apexEnabled: file.apexEnabled === true,
      main: { ...DEFAULT_POLICY.main, ...file.main },
    },
    timeoutMs: Number(file.timeoutMs) > 0 ? Number(file.timeoutMs) : 2500,
    samples: Math.min(5, Math.max(1, Number(file.classifySamples) || 3)),
    contextWindow: Number.isInteger(file.contextWindow) ? file.contextWindow : 4,
    logFile: process.env.JAO_LOG || file.logFile || '',
  }
}

/** The user's own model per thread, kept so a resume does not stay on a routed model (D-025). */
export function threadStore() {
  const path = join(dataDir(), 'threads.json')
  return {
    get: (id) => readJson(path, {})[id] ?? null,
    set(id, value) {
      try {
        const all = readJson(path, {})
        delete all[id]
        all[id] = value
        const kept = Object.fromEntries(Object.entries(all).slice(-200))
        mkdirSync(dataDir(), { recursive: true })
        writeFileSync(path, JSON.stringify(kept))
      } catch {
        // losing the record only costs the restore
      }
    },
  }
}
