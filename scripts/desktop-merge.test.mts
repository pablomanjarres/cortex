import assert from 'node:assert/strict'
import test from 'node:test'
import { decide, digest } from '../electron/desktop-merge.ts'

const against = (key: string, base: unknown, here: unknown, there: unknown) => decide(key, here, there, digest(base), base)

test('a change can travel either way, but two different edits stay on their devices', () => {
  const base = digest(['old'])
  assert.equal(decide('cortex-goals', ['new'], ['old'], base).action, 'push')
  assert.equal(decide('cortex-goals', ['old'], ['new'], base).action, 'pull')
  assert.equal(decide('cortex-goals', ['new'], ['new'], base).action, 'same')
  assert.equal(decide('cortex-goals', ['left'], ['right'], base).action, 'conflict')
  assert.equal(decide('cortex-goals', ['left'], ['right'], undefined).action, 'conflict')
  assert.equal(decide('cortex-goals', undefined, ['first'], undefined).action, 'pull')
  assert.equal(decide('cortex-goals', ['first'], undefined, undefined).action, 'push')
  assert.equal(decide('cortex-goals', ['first'], undefined, base).action, 'conflict')
})

test('a record removed on one side and untouched on the other is left alone', () => {
  const base = digest(['old'])
  assert.equal(decide('cortex-daily-stats-2026-01-01', ['old'], undefined, base).action, 'gone')
  assert.equal(decide('cortex-daily-stats-2026-01-01', undefined, ['old'], base).action, 'gone')
})

test('concurrent habit check-ins merge by day and id, including removals', () => {
  const old = { day: { a: true, b: true } }
  assert.deepEqual(against('cortex-habits-history', old, { day: { b: true } }, { day: { ...old.day, c: true } }),
    { action: 'merge', data: { day: { b: true, c: true } } })
})

test('list entries merge by id and keep newest-first order', () => {
  const [a, b] = [{ id: 1, text: 'a' }, { id: 2, text: 'b' }]
  const here = [{ id: 4, text: 'mine' }, a, { ...b, text: 'b edited' }]
  const there = [{ id: 3, text: 'theirs' }, b]
  assert.deepEqual(against('cortex-captures', [a, b], here, there),
    { action: 'merge', data: [{ id: 4, text: 'mine' }, { id: 3, text: 'theirs' }, { id: 2, text: 'b edited' }] })
})

test('the same field edited twice, or an edit against a removal, needs a person', () => {
  const row = { id: 1, text: 'a' }
  assert.equal(against('cortex-captures', [row], [{ ...row, text: 'x' }], [{ ...row, text: 'y' }]).action, 'conflict')
  assert.equal(against('cortex-captures', [row, { id: 2 }], [{ ...row, text: 'x' }, { id: 2 }], [{ id: 2 }]).action, 'conflict')
  assert.equal(against('cortex-notes', ['a'], ['a', 'b'], ['a', 'c']).action, 'conflict')
})

test('a timer stopped or switched on one desktop wins over a restart of the other', () => {
  const active = { id: 't1', projectId: 'p', startedAt: '2026-12-22T15:00:00.000Z', interrupted: false }
  const base = { projects: [], active, sessions: [{ id: 's1' }], reports: [] }
  const restarted = { ...base, active: null, sessions: [{ id: 's1' }, { id: 't1', endedAt: '2026-12-22T19:00:00.000Z', needsReview: true }] }
  const stopped = { ...base, active: null, sessions: [{ id: 's1' }, { id: 't1', endedAt: '2026-12-22T16:00:00.000Z', needsReview: false }] }
  const switched = { ...stopped, active: { ...active, id: 't2' } }
  for (const real of [stopped, switched]) {
    assert.deepEqual(against('cortex-project-time', base, real, restarted), { action: 'merge', data: real })
    assert.deepEqual(against('cortex-project-time', base, restarted, real), { action: 'merge', data: real })
  }
  assert.equal(against('cortex-project-time', base, base, restarted).action, 'pull')
  assert.equal(against('cortex-project-time', base, switched, { ...stopped, active: { ...active, id: 't3' } }).action, 'conflict')
})
