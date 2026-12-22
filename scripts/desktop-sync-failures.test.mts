import assert from 'node:assert/strict'
import test from 'node:test'
import { desktop, pair, serve } from './desktop-sync-harness.mts'

test('a backup standing in for a damaged record never replaces the good copy', async t => {
  const mac = desktop({ 'cortex-goals': ['old'] }), laptop = desktop({})
  const { state, sync } = pair(await serve(t, mac), laptop)
  await sync()
  mac.set('cortex-goals', ['new'])
  await sync()
  for (const [broken, good] of [[laptop, mac], [mac, laptop]]) {
    broken.set('cortex-goals', ['old'])
    broken.damaged.add('cortex-goals')
    await sync()
    assert.deepEqual(good.get('cortex-goals'), ['new'])
    assert.deepEqual(state.conflicts, ['cortex-goals'])
    await sync({ 'cortex-goals': good === mac ? 'there' : 'here' })
    assert.deepEqual(broken.get('cortex-goals'), ['new'])
    broken.damaged.clear()
  }
})

test('records copied before a pass was cut short keep their new base', async t => {
  const mac = desktop({ 'cortex-goals': [{ id: 1, text: 'a' }], 'cortex-last': 'x' }), laptop = desktop({})
  const build: { lost?: string } = {}
  const { state, sync } = pair(await serve(t, mac, build), laptop)
  await sync()
  mac.set('cortex-goals', [{ id: 1, text: 'b' }])
  laptop.set('cortex-last', 'y')
  build.lost = 'cortex-last'
  await assert.rejects(sync())
  laptop.set('cortex-goals', [{ id: 1, text: 'c' }])
  build.lost = undefined
  await sync()
  assert.deepEqual(state.conflicts, [])
  assert.deepEqual(mac.get('cortex-goals'), [{ id: 1, text: 'c' }])
  assert.equal(mac.get('cortex-last'), 'y')
})

test('one file that cannot be copied does not hold back the rest', async t => {
  const mac = desktop({ 'cortex-goals': [] }), laptop = desktop({}, { 'a-empty.png': '', 'b.png': 'two' })
  const { failed, sync } = pair(await serve(t, mac), laptop)
  await sync()
  assert.deepEqual([...mac.files], [['b.png', 'two']])
  assert.deepEqual([...failed], ['a-empty.png'])
  laptop.files.set('a-empty.png', 'one')
  failed.clear()
  await sync()
  assert.equal(mac.files.get('a-empty.png'), 'one')
})
