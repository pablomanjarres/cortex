import assert from 'node:assert/strict'
import test from 'node:test'

test('a browser page only syncs when the desktop behind it can write to the calendar', async () => {
  const asked: string[] = []
  const answers = [() => Promise.reject(new Error('Offline')), () => Response.json({ writable: false })]
  Object.assign(globalThis, {
    window: { addEventListener() {} },
    document: { hidden: true, visibilityState: 'hidden', addEventListener() {} },
    fetch: async (url: string) => {
      if (!url.startsWith('/api/calendar')) return Response.json({ values: {}, revs: {} })
      asked.push(url)
      return answers.shift()!()
    },
  })
  const { canWriteCalendar, syncAssignmentToCalendar } = await import('../src/lib/calendar-sync.ts')
  const removeDeadline = () => syncAssignmentToCalendar({ id: 'a', name: 'Essay', courseId: 'c' } as Parameters<typeof syncAssignmentToCalendar>[0], 'History', 'delete')
  await removeDeadline()
  await removeDeadline()
  assert.equal(await canWriteCalendar(), false)
  // One failed question, one answer, and no attempt to change an event or its mapping.
  assert.deepEqual(asked, ['/api/calendar/access', '/api/calendar/access'])
})
