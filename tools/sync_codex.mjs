// A Codex plugin is installed as its own folder only, so it carries a copy of the host-neutral core.
// Run after editing the core: `node tools/sync_codex.mjs`.
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CORE_FILES = ['policy.ts', 'jev.ts', 'types.ts', 'generated.ts']
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const from = join(root, 'plugins/jao-orchestrator/hooks')
const to = join(root, 'plugins/jao-codex/core')
mkdirSync(to, { recursive: true })
for (const file of CORE_FILES) copyFileSync(join(from, file), join(to, file))
console.log(`copied ${CORE_FILES.length} core files to plugins/jao-codex/core`)
