#!/usr/bin/env node
// `jao-codex [codex arguments]` — Codex with JAO routing: start the proxy, then the real TUI on it.
import { spawn } from 'node:child_process'
import { loadConfig } from './config.mjs'
import { startProxy } from './proxy.mjs'

const config = loadConfig()
if (!config.apiKey) console.error('jao-codex: TypeSafe 키가 없습니다(TYPESAFE_API_KEY). 라우팅 없이 실행됩니다.')

const codex = process.env.JAO_CODEX_BIN || 'codex'
const proxy = await startProxy(config, { codex })
const tui = spawn(codex, ['--remote', proxy.url, '--remote-auth-token-env', 'JAO_CODEX_TOKEN', ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: { ...process.env, JAO_CODEX_TOKEN: proxy.token },
})
// Ctrl+C belongs to the TUI; we leave when it does.
process.on('SIGINT', () => {})
tui.on('error', (error) => {
  console.error(`jao-codex: codex 를 실행하지 못했습니다 — ${error.message}`)
  proxy.close()
  process.exit(1)
})
tui.on('exit', (code) => {
  proxy.close()
  // Codex's own farewell names this run's proxy address, which is gone now.
  if (!process.argv.some((a) => ['--version', '-V', '--help', '-h'].includes(a))) console.log('jao-codex: 프록시를 종료했습니다. 위의 --remote 주소는 쓸 수 없습니다. 이어서 하려면 jao-codex 에 resume 을 붙여 실행하세요.')
  process.exit(code ?? 1)
})
