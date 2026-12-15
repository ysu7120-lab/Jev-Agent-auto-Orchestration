// Run: node --test plugins/jao-orchestrator/hooks/pending.test.ts   (Node 22.18+ strips types)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import type { Decision } from './types.ts'

// policy.ts imports './types' without an extension; resolve that to .ts for this run.
register(
  'data:text/javascript,' +
    encodeURIComponent(
      "export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.'))return n(s+'.ts',c);throw e}}",
    ),
)
const { joinsRunningTurn, pendingDecisions } = await import('./policy.ts')

const dec = (tier: string) => ({ tier }) as unknown as Decision

// Mirrors prompt.submit (request origin) and turn.step index 0 of jao-orchestrator.tsx.
function session() {
  const pending = pendingDecisions()
  return {
    submit(e: { turnId?: string }, decision: Decision) {
      if (joinsRunningTurn(e)) return
      pending.put(decision)
    },
    startTurn: () => pending.take(),
  }
}

test('a request typed during a running turn does not drop the next turn decision', () => {
  const s = session()
  s.submit({}, dec('A'))
  assert.equal(s.startTurn()?.tier, 'A')
  s.submit({ turnId: 'turn-A' }, dec('mid-1')) // queued into turn A
  s.submit({ turnId: 'turn-A' }, dec('mid-2'))
  s.submit({}, dec('B')) // the prompt that starts turn B
  assert.equal(s.startTurn()?.tier, 'B')
})

test('without the guard the stale entries make turn B undecided (the bug)', () => {
  const pending = pendingDecisions()
  pending.put(dec('A'))
  pending.take()
  pending.put(dec('mid-1'))
  pending.put(dec('B'))
  assert.equal(pending.take(), null)
})
