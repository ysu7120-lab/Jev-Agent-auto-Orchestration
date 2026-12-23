// Loads the host-neutral JAO core (copied from the Claude Code plugin by tools/sync_codex.mjs).
// Node ≥ 22.18 strips the types; the only gap is the extensionless `./types` import.
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts') && !/\.[cm]?[jt]sx?$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const hooks = '../core'
export const policy = await import(`${hooks}/policy.ts`)
export const jev = await import(`${hooks}/jev.ts`)
export const generated = await import(`${hooks}/generated.ts`)
