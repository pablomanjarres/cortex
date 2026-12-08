import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const calendarModule = pathToFileURL(path.join(root, 'electron/calendar.ts')).href

type ReadResult = { rejected: boolean; value?: unknown; error?: string }

// electron/calendar.ts needs Electron and the compiled Swift helper, so the read
// runs in a child process with both replaced: userData points at a temp folder
// and every helper call fails the way a timeout or a denied permission does.
async function readRangeWithFailingHelper(): Promise<ReadResult> {
  const userData = mkdtempSync(path.join(tmpdir(), 'cortex-calendar-'))
  const script = `
    import { mock } from 'node:test'
    mock.module('electron', { namedExports: { app: { getPath: () => ${JSON.stringify(userData)} } } })
    mock.module('child_process', { namedExports: {
      execSync: () => Buffer.from(''),
      execFile: (_bin, _args, _opts, done) => {
        queueMicrotask(() => done(new Error('Command failed: cal-helper read-range'), '', 'not authorized'))
        return {}
      },
    } })
    const { getEventsInRange } = await import(${JSON.stringify(calendarModule)})
    try {
      const value = await getEventsInRange('2027-03-13', '2027-03-18')
      console.log(JSON.stringify({ rejected: false, value }))
    } catch (e) {
      console.log(JSON.stringify({ rejected: true, error: e instanceof Error ? e.message : String(e) }))
    }
  `
  try {
    const { stdout } = await exec(
      process.execPath,
      ['--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script],
      { cwd: root },
    )
    return JSON.parse(stdout.trim().split('\n').pop() || '{}') as ReadResult
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}

test('a failed calendar range read rejects instead of looking like an empty calendar', async () => {
  const result = await readRangeWithFailingHelper()
  assert.equal(result.rejected, true, `expected a rejection, got ${JSON.stringify(result)}`)
  assert.match(result.error || '', /read-range/)
})

// The real helper runs through the real execFile; only Electron and the Swift
// compile are replaced. The stand-in helper prints `count` events of ~1 KB each.
async function readRangeFromHelperPrinting(count: number): Promise<ReadResult> {
  const userData = mkdtempSync(path.join(tmpdir(), 'cortex-calendar-'))
  const event = { id: 'E', title: 'x'.repeat(900), startDate: '2027-03-15T13:00:00Z', endDate: '2027-03-15T14:00:00Z', calendar: 'Holidays', isAllDay: false, notes: '', lastModified: '', recurrence: '' }
  writeFileSync(path.join(userData, 'events.json'), JSON.stringify(Array.from({ length: count }, (_, i) => ({ ...event, id: `E${i}` }))))
  writeFileSync(path.join(userData, 'cal-helper'), '#!/bin/sh\ncat "$(dirname "$0")/events.json"\n', { mode: 0o755 })
  const script = `
    import { mock } from 'node:test'
    import { execFile } from 'node:child_process'
    mock.module('electron', { namedExports: { app: { getPath: () => ${JSON.stringify(userData)} } } })
    mock.module('child_process', { namedExports: { execSync: () => Buffer.from(''), execFile } })
    const { getEventsInRange } = await import(${JSON.stringify(calendarModule)})
    try {
      const value = await getEventsInRange('2026-11-07', '2027-12-07')
      console.log(JSON.stringify({ rejected: false, value: value.length }))
    } catch (e) {
      console.log(JSON.stringify({ rejected: true, error: e instanceof Error ? e.message : String(e) }))
    }
  `
  try {
    const { stdout } = await exec(
      process.execPath,
      ['--experimental-test-module-mocks', '--no-warnings', '--import', 'tsx', '--input-type=module', '-e', script],
      { cwd: root },
    )
    return JSON.parse(stdout.trim().split('\n').pop() || '{}') as ReadResult
  } finally {
    rmSync(userData, { recursive: true, force: true })
  }
}

test('a year of events larger than 1 MB still reads', async () => {
  const result = await readRangeFromHelperPrinting(3000)
  assert.deepEqual(result, { rejected: false, value: 3000 })
})
