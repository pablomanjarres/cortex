import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

test('the tray starts before media is copied and keeps picks and progress when a sync is cut short', async (t) => {
  const userData = mkdtempSync(path.join(tmpdir(), 'cortex-windows-desktop-'))
  t.after(() => rmSync(userData, { recursive: true, force: true }))
  writeFileSync(path.join(userData, 'desktop-peer.json'), '{"id":"mac"}')
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import { mock } from 'node:test'
    let items = [], pass = 0
    class Tray { on() {} setToolTip() {} setContextMenu(menu) { items = menu } }
    mock.module('electron', { namedExports: {
      app: { getPath: () => ${JSON.stringify(userData)}, quit() {} }, Tray, Menu: { buildFromTemplate: rows => rows },
      nativeImage: { createFromPath: () => ({ resize: () => null }) },
    } })
    mock.module('./electron/crypto.ts', { namedExports: {
      encryptAndWriteAsync: async (file, text) => fs.writeFileSync(file, text), readAndDecryptAsync: async file => fs.readFileSync(file, 'utf8'),
    } })
    mock.module('./electron/calendar.ts', { namedExports: { refreshCalendarCache: async () => {} } })
    const passes = []
    mock.module('./electron/desktop-sync.ts', { namedExports: {
      resolvePeer: async () => 'http://mac',
      peerMedia: async () => [],
      syncMedia: () => new Promise(resolve => { finishMedia = resolve }),
      syncRecords: async (origin, store, state, options) => {
        passes.push(options)
        state.conflicts = ['cortex-note']
        state.hashes['cortex-goals'] = String(++pass)
        if (pass === 3) throw new Error('The other computer went to sleep')
      },
    } })
    let finishMedia
    const settle = () => new Promise(resolve => setTimeout(resolve, 20))
    const saved = () => JSON.parse(fs.readFileSync(${JSON.stringify(path.join(userData, 'desktop-sync.enc'))}, 'utf8')).hashes['cortex-goals']
    const { startWindowsDesktop } = await import('./electron/windows-desktop.ts')

    await startWindowsDesktop({ records: {}, media: {} }, () => {})
    assert.equal(saved(), '1')
    await settle()
    finishMedia()
    await settle()

    const keepMine = () => items.find(row => row.label === 'Changed on both computers').submenu[0].submenu[0]
    keepMine().click()
    await settle()
    assert.equal(saved(), '3')
    items.find(row => row.label === 'Sync now').click()
    await settle()
    finishMedia()
    await settle()
    items.find(row => row.label === 'Sync now').click()
    await settle()
    const mine = { 'cortex-note': 'here' }
    assert.deepEqual(passes.map(options => options.choices), [{}, {}, mine, mine, {}])
    console.log('passed')
    process.exit(0)
  `
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script,
  ], { cwd: path.resolve(import.meta.dirname, '..') })
  assert.match(stdout, /passed/)
})
