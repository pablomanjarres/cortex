// Global calendar sync hook — runs on app startup regardless of which page is active
// Handles initial reconciliation + periodic polling for external changes

import { useEffect, useRef } from 'react'
import { readStore, readStoreLatest, updateStoreValue } from './store'
import {
  canWriteCalendar,
  reconcileAssignments,
  reconcileBirthdays,
  reconcileClasses,
  detectExternalChanges,
  reportSyncHealth,
  type AssignmentLike,
  type ClassLike,
  type ContactLike,
  type CourseLike,
  type ExternalChange,
} from './calendar-sync'

// A corrupted key (e.g. a JSON string where an array lives) must degrade to
// "skip + breadcrumb", never throw above the per-item catches — a non-array
// here once killed the whole reconcile silently on every poll.
function asArray<T>(v: unknown, context?: string): T[] {
  if (Array.isArray(v)) return v as T[]
  if (v !== null && v !== undefined && context) reportSyncHealth(context, `expected array, got ${typeof v}`)
  return []
}

// Legacy fallback for event titles — only used if the courses store is empty.
// The live list comes from cortex-student-courses (seeded at launch), so new
// semesters' courses get proper names without touching this file.
const FALLBACK_COURSES: CourseLike[] = [
  { id: 'formales', name: 'Formal Languages' },
  { id: 'physics', name: 'Physics II' },
  { id: 'algorithms', name: 'Algorithms' },
  { id: 'dbms', name: 'DB Management' },
  { id: 'stats', name: 'Prob & Stats' },
  { id: 'imagination', name: 'Creativity' },
]

async function loadCourses(): Promise<CourseLike[]> {
  const stored = asArray<CourseLike>(await readStore<CourseLike[]>('cortex-student-courses', []), 'corrupt:cortex-student-courses')
  return stored.length > 0 ? stored : FALLBACK_COURSES
}

export function useCalendarSync() {
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true

    async function init() {
      if (!(await canWriteCalendar())) return
      try {
        // Load data from store
        const keys = ['cortex-student-assignments', 'cortex-contacts', 'cortex-classes'] as const
        const [assignments, contacts, classes] = (await Promise.all([
          readStore<AssignmentLike[]>(keys[0], []),
          readStore<ContactLike[]>(keys[1], []),
          readStore<ClassLike[]>(keys[2], []),
        ])).map((v, i) => asArray(v, `corrupt:${keys[i]}`)) as [AssignmentLike[], ContactLike[], ClassLike[]]

        // Reconcile assignments with deadlines
        if (assignments.length > 0) {
          await reconcileAssignments(assignments, await loadCourses())
        }

        // Reconcile birthdays
        if (contacts.length > 0) {
          await reconcileBirthdays(contacts)
        }

        // Reconcile the weekly class schedule
        if (classes.length > 0) {
          await reconcileClasses(classes)
        }

        console.log('[Cortex] Calendar sync: initial reconciliation complete')
      } catch (e) {
        console.error('[Cortex] Calendar sync init error:', e)
        reportSyncHealth('init', e)
      }
    }

    // Delay startup sync slightly to let the app settle
    const timeout = setTimeout(init, 2000)
    return () => clearTimeout(timeout)
  }, [])

  // Periodic polling for external changes: first poll after 10s, then every 5 min
  useEffect(() => {
    const timeout = setTimeout(pollCalendar, 10000)
    const interval = setInterval(pollCalendar, 5 * 60 * 1000)
    return () => { clearTimeout(timeout); clearInterval(interval) }
  }, [])
}

/**
 * The items with each pulled value set, where the item still holds the value
 * the pull compared: anything edited since is left alone. A corrupt
 * (non-array) value is returned as it is, never replaced with a list.
 */
function withPulledValues<T extends { id: string }>(items: T[], changes: ExternalChange[], field: keyof T & ExternalChange['field']): T[] {
  if (!Array.isArray(items)) return items
  const pulled = new Map(changes.map((ch) => [ch.cortexId, ch]))
  return items.map((item) => {
    const ch = pulled.get(item.id)
    return ch?.newValue && item[field] === ch.oldValue ? { ...item, [field]: ch.newValue } : item
  })
}

/**
 * Writes the changes found in the calendar into the Cortex stores: one
 * functional update per store, applied to its latest value, so changes from
 * other clients and the other pulled changes all survive.
 */
export function applyExternalChanges(changes: ExternalChange[]): void {
  const deadlines = changes.filter((ch) => ch.cortexType === 'assignment' && ch.field === 'deadline')
  if (deadlines.length > 0) {
    updateStoreValue<AssignmentLike[]>('cortex-student-assignments', [], (assignments) => withPulledValues(assignments, deadlines, 'deadline'))
  }
  const birthdays = changes.filter((ch) => ch.cortexType === 'birthday' && ch.field === 'birthday')
  if (birthdays.length > 0) {
    updateStoreValue<ContactLike[]>('cortex-contacts', [], (contacts) => withPulledValues(contacts, birthdays, 'birthday'))
  }
}

/**
 * One poll: sends what changed in Cortex to the calendar, then pulls what
 * changed in the calendar. It reads the lists with edits not saved yet, so it
 * never sends an older value than the one the app has just sent.
 */
export async function pollCalendar(): Promise<void> {
  if (!(await canWriteCalendar())) return
  try {
    // Reconcile the class schedule so classes added/removed via MCP (which
    // writes cortex-classes directly) reach the calendar without an app restart.
    const classes = asArray<ClassLike>(await readStoreLatest<ClassLike[]>('cortex-classes', []), 'corrupt:cortex-classes')
    await reconcileClasses(classes)

    // Same for assignments: MCP-written deadlines (write_data on
    // cortex-student-assignments) must reach the calendar without waiting
    // for a relaunch. reconcileAssignments hash-compares against the sync
    // state, so unchanged items are no-ops.
    const polledAssignments = asArray<AssignmentLike>(await readStoreLatest<AssignmentLike[]>('cortex-student-assignments', []), 'corrupt:cortex-student-assignments')
    if (polledAssignments.length > 0) {
      await reconcileAssignments(polledAssignments, await loadCourses())
    }

    // Birthdays too (the MCP server writes cortex-contacts directly), before
    // the pull: a birthday not sent yet would read as moved in the calendar.
    const contacts = asArray<ContactLike>(await readStoreLatest<ContactLike[]>('cortex-contacts', []), 'corrupt:cortex-contacts')
    if (contacts.length > 0) {
      await reconcileBirthdays(contacts)
    }

    // Events missing from the read window come back as 'deleted'; the poll
    // leaves those alone, so only moved dates count as pulled.
    const changes = (await detectExternalChanges({ assignments: polledAssignments, contacts })).filter((ch) => ch.field !== 'deleted')
    if (changes.length === 0) return
    applyExternalChanges(changes)
    console.log(`[Cortex] Calendar sync: ${changes.length} external changes applied`)
  } catch (e) {
    console.error('[Cortex] Calendar poll error:', e)
    reportSyncHealth('poll', e)
  }
}
