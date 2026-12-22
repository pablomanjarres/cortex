import assert from 'node:assert/strict'
import test from 'node:test'
import { peerMedia, peerOrigin, validKey, validMedia } from '../electron/desktop-sync.ts'
import { desktop, listen, pair, serve } from './desktop-sync-harness.mts'

test('only the paired online peer can supply an address', () => {
  const peer = { ID: 'device', Online: true, TailscaleIPs: ['100.64.1.2'] }
  assert.equal(peerOrigin([peer], 'device'), 'http://100.64.1.2:3456')
  assert.equal(peerOrigin([peer], 'other'), null)
  assert.equal(peerOrigin([{ ...peer, Online: false }], 'device'), null)
  assert.equal(peerOrigin([{ ...peer, TailscaleIPs: ['192.168.1.1'] }], 'device'), null)
  assert.equal(validKey('../notes'), false)
  assert.equal(validKey('cortex-habits 2'), false)
  assert.equal(validKey('cortex-habits'), true)
  assert.equal(validKey('cortex-cache-projects'), false)
  assert.equal(validMedia('.DS_Store'), false)
  assert.equal(validMedia('cap-1-0.png'), true)
})

test('edits made apart reach both desktops, work timer included', async t => {
  const mac = desktop({ 'cortex-goals': [{ id: 1, done: false }], 'cortex-project-time': { sessions: [] }, 'cortex-books': ['a'] })
  const laptop = desktop({})
  const { state, sync } = pair(await serve(t, mac), laptop)
  await sync()
  assert.deepEqual(laptop.get('cortex-goals'), [{ id: 1, done: false }])

  // The Mac is off for a while. Both sides change, some of it in the same record.
  laptop.set('cortex-project-time', { sessions: [{ id: 's1' }] })
  laptop.set('cortex-goals', [{ id: 1, done: true }])
  laptop.set('cortex-thoughts', ['new here'])
  mac.set('cortex-goals', [{ id: 2, done: false }, { id: 1, done: false }])
  mac.set('cortex-books', ['a', 'b'])
  await sync()
  for (const side of [mac, laptop]) {
    assert.deepEqual(side.get('cortex-project-time'), { sessions: [{ id: 's1' }] })
    assert.deepEqual(side.get('cortex-goals'), [{ id: 2, done: false }, { id: 1, done: true }])
    assert.deepEqual(side.get('cortex-thoughts'), ['new here'])
    assert.deepEqual(side.get('cortex-books'), ['a', 'b'])
  }
  assert.deepEqual(state.conflicts, [])
})

test('a real conflict keeps both copies until someone picks one', async t => {
  const mac = desktop({ 'cortex-note': 'old', 'cortex-plan': 'old' }), laptop = desktop({})
  const { state, sync } = pair(await serve(t, mac), laptop)
  await sync()
  for (const key of ['cortex-note', 'cortex-plan']) { mac.set(key, 'mac'); laptop.set(key, 'laptop') }
  await sync()
  assert.deepEqual(state.conflicts.sort(), ['cortex-note', 'cortex-plan'])
  assert.deepEqual([mac.get('cortex-note'), laptop.get('cortex-note')], ['mac', 'laptop'])
  await sync({ 'cortex-note': 'here', 'cortex-plan': 'there' })
  assert.deepEqual(state.conflicts, [])
  assert.deepEqual([mac.get('cortex-note'), laptop.get('cortex-note')], ['laptop', 'laptop'])
  assert.deepEqual([mac.get('cortex-plan'), laptop.get('cortex-plan')], ['mac', 'mac'])
})

test('new media copies both ways and deleted media does not come back', async t => {
  const mac = desktop({ 'cortex-goals': [] }, { 'cap-1.png': 'one', 'mat-2.pdf': 'two' })
  const laptop = desktop({}, { 'cap-3.png': 'three', '.hidden': 'x' })
  const { sync } = pair(await serve(t, mac), laptop)
  await sync()
  assert.deepEqual([...mac.files.keys()].sort(), ['cap-1.png', 'cap-3.png', 'mat-2.pdf'])
  assert.equal(laptop.files.get('mat-2.pdf'), 'two')
  assert.equal(mac.files.get('cap-3.png'), 'three')
  mac.files.delete('cap-1.png')
  laptop.files.delete('mat-2.pdf')
  await sync()
  assert.equal(mac.files.has('cap-1.png'), false)
  assert.equal(laptop.files.has('mat-2.pdf'), false)
})

test('an older build still gets ordinary records, and the rest once it is updated', async t => {
  const mac = desktop({ 'cortex-goals': ['a'], 'cortex-project-time': { sessions: [] } }), laptop = desktop({})
  const build = { older: true }
  const { state, sync } = pair(await serve(t, mac, build), laptop)
  await sync()
  laptop.set('cortex-goals', ['a', 'b'])
  laptop.set('cortex-project-time', { sessions: [{ id: 's1' }] })
  laptop.files.set('cap-1.png', 'one')
  await sync()
  assert.deepEqual(mac.get('cortex-goals'), ['a', 'b'])
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [] })
  assert.deepEqual(state.conflicts, [])
  build.older = false
  await sync()
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [{ id: 's1' }] })
  assert.equal(mac.files.get('cap-1.png'), 'one')
})

test('a peer that disappears stops the pass without touching local records', async t => {
  const laptop = desktop({ 'cortex-goals': ['mine'] })
  const { state, sync } = pair(await listen(t, (_req, res) => { res.destroy() }), laptop)
  const before = structuredClone(state)
  await assert.rejects(sync())
  assert.deepEqual(laptop.get('cortex-goals'), ['mine'])
  assert.deepEqual(state, before)
})

test('web pages and incomplete writes cannot reach managed records', async t => {
  const mac = desktop({ 'cortex-project-time': { sessions: [] } })
  const origin = await serve(t, mac)
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + '/api/desktop-sync/record', { method: 'POST', headers, body: JSON.stringify(body) })
  const write = { key: 'cortex-project-time', data: { sessions: ['x'] }, baseRev: '1' }
  assert.equal((await post(write, { Origin: 'https://example.com' })).status, 403)
  assert.equal((await post({ key: write.key, data: write.data })).status, 400)
  assert.equal((await post({ ...write, baseRev: '9' })).status, 409)
  assert.equal((await fetch(origin + '/api/desktop-sync/other')).status, 404)
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [] })
  assert.equal((await post(write)).status, 200)
})

test('only the paired desktop reaches managed records and media', async t => {
  const mac = desktop({ 'cortex-project-time': { sessions: [] } }, { 'cap-1.png': 'one' })
  const origin = await serve(t, mac, { stranger: true })
  const body = JSON.stringify({ key: 'cortex-project-time', data: {}, baseRev: '1' })
  assert.equal((await fetch(origin + '/api/desktop-sync/record', { method: 'POST', body })).status, 403)
  assert.equal(await peerMedia(origin), null)
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [] })
})
