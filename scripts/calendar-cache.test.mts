import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

test('Windows reads encrypted events on first launch and offline, without Apple helpers or writes', async (t) => {
  const userData = mkdtempSync(path.join(tmpdir(), 'cortex-calendar-cache-'))
  t.after(() => rmSync(userData, { recursive: true, force: true }))
  const script = `
    import assert from 'node:assert/strict'
    import fs from 'node:fs'
    import path from 'node:path'
    import { mock } from 'node:test'
    const root = ${JSON.stringify(userData)}
    const safeStorage = { isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: bytes => bytes.toString() }
    mock.module('electron', { namedExports: { app: { getPath: () => root }, safeStorage } })
    const helper = mock.fn(() => { throw new Error('Unexpected Apple helper') })
    mock.module('child_process', { namedExports: { execSync: helper, execFile: helper } })
    const calendar = await import('./electron/calendar.ts')
    const { initEncryption } = await import('./electron/crypto.ts')
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const origin = 'http://127.0.0.1:3456'
    await assert.rejects(calendar.refreshCalendarCache(origin), /requires encryption/)
    assert.equal(initEncryption(root), 'ok')
    await assert.rejects(calendar.getTodayEvents(), /no local copy/)
    const date = new Date()
    const day = offset => new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset)
    const stamp = (offset, minutes) => new Date(day(offset).getTime() + minutes * 60_000).toISOString()
    const event = (id, from, to) => ({ id, title: 'Test meeting', startDate: from, endDate: to, calendar: 'Test', isAllDay: false, notes: '', lastModified: '', recurrence: '' })
    const events = [event('before', stamp(0, -60), stamp(0, 0)), event('crossing', stamp(0, -30), stamp(0, 30)),
      event('today', stamp(0, 60), stamp(0, 90)), event('after', stamp(1, 0), stamp(1, 30))]
    globalThis.fetch = async (url, opts) => {
      assert.equal(opts.redirect, 'error')
      assert.ok(opts.signal instanceof AbortSignal)
      const u = new URL(url)
      assert.equal(u.pathname, '/api/calendar/events')
      // A year view needs whole years, and the Obsidian calendar plans 24 months ahead.
      assert.equal(u.searchParams.get('start'), (date.getFullYear() - 1) + '-01-01')
      assert.equal(u.searchParams.get('end'), (date.getFullYear() + 3) + '-01-01')
      return Response.json(events)
    }
    const refresh = calendar.refreshCalendarCache(origin)
    const today = await calendar.getTodayEvents()
    await refresh
    assert.deepEqual(today.map(e => e.id), ['crossing', 'today'])
    assert.equal(today[1].startTime, '01:00')
    const cache = path.join(root, 'calendar-cache.enc')
    const saved = fs.readFileSync(cache)
    assert.equal(saved.toString('ascii', 0, 4), 'CTX1')
    assert.ok(!saved.includes('Test meeting'))
    for (const response of [() => Promise.reject(new Error('Offline')), () => Response.json([{}]), () => new Response('', { status: 503 })]) {
      globalThis.fetch = response
      await assert.rejects(calendar.refreshCalendarCache(origin))
      assert.deepEqual(fs.readFileSync(cache), saved)
    }
    const dateOnly = offset => day(offset).toISOString().slice(0, 10)
    assert.deepEqual(await calendar.getEventsInRange(dateOnly(0), dateOnly(1)), events.slice(1, 3))
    const january = year => [year + '-01-01', year + '-02-01']
    assert.deepEqual(await calendar.getEventsInRange(...january(date.getFullYear() - 1)), [])
    await assert.rejects(calendar.getEventsInRange(...january(date.getFullYear() - 2)), /Outside/)
    await assert.rejects(calendar.getEventsInRange(...january(date.getFullYear() + 3)), /Outside/)
    assert.deepEqual(await calendar.getCalendarEvent('today'), events[2])
    assert.equal(await calendar.getCalendarEvent('absent'), null)
    assert.equal((await calendar.createCalendarEvent(events[0])).success, false)
    assert.equal((await calendar.updateCalendarEvent('today', {})).success, false)
    assert.equal((await calendar.deleteCalendarEvent('today')).success, false)
    assert.equal((await calendar.syncBirthdays([{ name: 'Test', birthday: '2000-01-02' }])).created, 0)
    assert.equal(helper.mock.callCount(), 0)
    assert.deepEqual(fs.readFileSync(cache), saved)
    console.log('passed')
  `
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script,
  ], { cwd: path.resolve(import.meta.dirname, '..'), env: { ...process.env, TZ: 'America/Bogota' } })
  assert.match(stdout, /passed/)
})
