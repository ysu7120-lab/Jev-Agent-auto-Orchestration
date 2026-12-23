#!/usr/bin/env node
// Creates the `jao-codex` command. `--bin-dir <dir>` picks where; `--remove` undoes it.
import { execSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const windows = process.platform === 'win32'
const args = process.argv.slice(2)
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex')
const dataDir = join(codexHome, 'jao')
const launcher = join(dataDir, 'launch.mjs')

function defaultBinDir() {
  try {
    const prefix = execSync('npm prefix -g', { encoding: 'utf8' }).trim()
    return windows ? prefix : join(prefix, 'bin')
  } catch {
    return join(homedir(), '.local', 'bin')
  }
}

const binDir = resolve(option('--bin-dir') ?? defaultBinDir())
const shims = windows ? ['jao-codex.cmd', 'jao-codex'] : ['jao-codex']
// a `jao-codex` somebody else made is never overwritten or removed
const MARK = 'JAO-CODEX-SHIM'
const foreign = (path) => existsSync(path) && !readFileSync(path, 'utf8').includes(MARK)

if (args.includes('--remove')) {
  for (const name of shims) {
    const path = join(binDir, name)
    if (existsSync(path) && !foreign(path)) rmSync(path)
  }
  if (existsSync(launcher)) rmSync(launcher)
  console.log(`jao-codex 명령을 지웠습니다. 설정 파일(${join(dataDir, 'config.json')})은 남겨 둡니다.`)
  process.exit(0)
}

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error(`Node.js 22.18 이상이 필요합니다(현재 ${process.versions.node}).`)
  process.exit(1)
}
const taken = shims.map((name) => join(binDir, name)).find(foreign)
if (taken) {
  console.error(`${taken} 가 이미 있고 JAO 가 만든 것이 아닙니다. 덮어쓰지 않았습니다. --bin-dir 로 다른 폴더를 지정하세요.`)
  process.exit(1)
}

// The launcher finds the newest installed version, so a plugin upgrade needs no second setup.
// Installed from the plugin cache the folder is …/jao-codex/<version>; from a checkout it is the folder itself.
const versioned = /^\d+\.\d+\.\d+/.test(pluginRoot.split(/[\\/]/).pop())
mkdirSync(dataDir, { recursive: true })
writeFileSync(
  launcher,
  `// ${MARK}: written by the jao-codex plugin's setup.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const root = ${JSON.stringify(versioned ? dirname(pluginRoot) : pluginRoot)}
const versions = ${versioned}
  ? readdirSync(root).filter((v) => existsSync(join(root, v, 'src', 'jao-codex.mjs'))).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  : ['.']
const main = versions.length ? join(root, versions.at(-1), 'src', 'jao-codex.mjs') : null
if (!main || !existsSync(main)) {
  console.error('jao-codex 플러그인이 없습니다. codex plugin add jao-codex@jao 로 다시 설치하세요.')
  process.exit(1)
}
await import(pathToFileURL(main).href)
`,
)

mkdirSync(binDir, { recursive: true })
if (windows) writeFileSync(join(binDir, 'jao-codex.cmd'), `@echo off\r\nrem ${MARK}\r\nnode "${launcher}" %*\r\n`)
const sh = join(binDir, 'jao-codex')
writeFileSync(sh, `#!/bin/sh\n# ${MARK}\nexec node "${launcher.replace(/\\/g, '/')}" "$@"\n`)
if (!windows) chmodSync(sh, 0o755)

const config = join(dataDir, 'config.json')
if (!existsSync(config)) writeFileSync(config, `${JSON.stringify({ mode: 'active', locale: 'ko', typesafeApiKey: '' }, null, 2)}\n`)

const samePath = (a) => (windows ? resolve(a).toLowerCase() === binDir.toLowerCase() : resolve(a) === binDir)
const onPath = (process.env.PATH ?? '').split(delimiter).filter(Boolean).some(samePath)
let hasKey = Boolean(process.env.TYPESAFE_API_KEY)
try {
  const saved = JSON.parse(readFileSync(config, 'utf8'))
  hasKey ||= Boolean(saved.typesafeApiKey || saved.envFile)
} catch {
  console.log(`주의: ${config} 를 읽지 못했습니다(JSON 형식 확인).`)
}

console.log(`jao-codex 명령을 만들었습니다: ${join(binDir, shims[0])}`)
if (!onPath) console.log(`주의: ${binDir} 가 PATH 에 없습니다. PATH 에 추가해야 jao-codex 로 실행됩니다.`)
if (!hasKey) console.log(`남은 일: TypeSafe API 키를 ${config} 의 typesafeApiKey 에 넣거나 TYPESAFE_API_KEY 환경 변수로 설정하세요. 키가 없으면 라우팅하지 않습니다.`)
console.log('새 터미널에서 codex 대신 jao-codex 를 실행하면 적용됩니다.')
