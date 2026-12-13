import type { GitHubStats, LemonStats, VercelStats, SupabaseStats } from './metrics'
import type { CloudCostCache, CloudCostSettings, CloudCostSourceStatus, CloudProvider } from '../../electron/cloud-cost-types'
import type { WorkEvidence, WorkHoursCommand, WorkHoursState } from '../../electron/work-hours-model'
import type { KnowledgeLinkResult } from '../../electron/knowledge/refs'

export interface ProjectInfo {
  name: string
  path: string
  description: string | null
  type: 'app' | 'monorepo' | 'library' | 'skill' | 'assets' | 'unknown'
  hasPackageJson: boolean
  hasClaude: boolean
  gitRemote: string | null
  latestCommit: { message: string; date: string } | null
  workflows: { name: string; scheduled: boolean; cron?: string }[]
  techStack: string[]
  scripts: string[]
  connections: string[]
}

interface CalendarEvent {
  id?: string
  title: string
  startTime: string
  endTime: string
  startISO?: string
  endISO?: string
  calendar: string
  isAllDay: boolean
}

interface CalendarEventFull {
  id: string
  title: string
  startDate: string
  endDate: string
  calendar: string
  isAllDay: boolean
  notes: string
  lastModified: string
  recurrence: string
}

interface CreateEventPayload {
  title: string
  startDate: string
  endDate?: string
  isAllDay: boolean
  calendar?: string
  notes?: string
  recurrence?: string
  skipDates?: string[] // YYYY-MM-DD occurrences of the recurring event to leave out
}

/** Which occurrences an update touches; defaults to the whole series. */
type UpdateSpan = 'thisEvent' | 'futureEvents'

type UpdateEventPayload = Partial<CreateEventPayload> & { span?: UpdateSpan }

interface ElectronAPI {
  platform: string
  calendar: {
    getTodayEvents: () => Promise<CalendarEvent[]>
    syncBirthdays: (birthdays: { name: string; birthday: string }[]) => Promise<{ created: number; skipped: number }>
    createEvent: (payload: CreateEventPayload) => Promise<{ id: string; success: boolean; missedDates?: string[] }>
    updateEvent: (eventId: string, payload: UpdateEventPayload) => Promise<{ success: boolean }>
    deleteEvent: (eventId: string) => Promise<{ success: boolean }>
    getEventsInRange: (start: string, end: string) => Promise<CalendarEventFull[]>
    getEvent: (eventId: string) => Promise<CalendarEventFull | null>
  }
  tray: {
    updateStats: (stats: { tasks: string; habits: string; score: string }) => void
    sprintSync: (data: { active: boolean; endTimeMs?: number; task?: string }) => void
  }
  onSprintAction: (callback: (action: string, data?: { duration?: number }) => void) => void
  keychain: {
    save: (service: string, value: string) => Promise<boolean>
    get: (service: string) => Promise<string | null>
    delete: (service: string) => Promise<boolean>
    has: (service: string) => Promise<boolean>
    list: () => Promise<string[]>
  }
  integrations: {
    github: () => Promise<(GitHubStats & { error?: undefined }) | { error: string } | null>
    lemon: () => Promise<(LemonStats & { error?: undefined }) | { error: string } | null>
    vercel: () => Promise<(VercelStats & { error?: undefined }) | { error: string } | null>
    supabase: () => Promise<(SupabaseStats & { error?: undefined }) | { error: string } | null>
  }
  cloudCosts: {
    refresh: (settings?: CloudCostSettings) => Promise<CloudCostCache | null>
    status: () => Promise<Record<CloudProvider, CloudCostSourceStatus>>
    gcpCredentialStatus: () => Promise<{ configured: boolean; email: string | null }>
    importGcpCredential: (json: string, settings: CloudCostSettings) => Promise<{ ok: boolean; email?: string; error?: string; source?: CloudCostSourceStatus | null }>
    removeGcpCredential: (settings: CloudCostSettings) => Promise<boolean>
  }
  media: {
    save: (id: string, base64: string) => Promise<boolean>
    load: (id: string) => Promise<string | null>
    delete: (id: string) => Promise<boolean>
  }
  notify: {
    pushover: (category: string, message: string) => Promise<boolean>
  }
  data: {
    read: (key: string) => Promise<unknown | null>
    write: (key: string, data: unknown) => Promise<boolean>
    listKeys: () => Promise<string[]>
    exportAll: () => Promise<string | null>
    importAll: (json: string) => Promise<{ success: boolean; count?: number; error?: string }>
    getPath: () => Promise<string>
    getStats: () => Promise<{ key: string; size: number }[]>
  }
  projects: {
    scan: () => Promise<ProjectInfo[]>
  }
  /** Absent in builds that predate the knowledge vault integration. */
  knowledge?: {
    open: (ref: string) => Promise<KnowledgeLinkResult>
  }
  workHours: {
    command: (command: WorkHoursCommand) => Promise<{ ok: true; state: WorkHoursState } | { ok: false; error: string }>
    evidence: (prUrl: string) => Promise<WorkEvidence>
  }
  automation: {
    scheduledTasks: () => Promise<{ name: string; description: string }[]>
  }
  onNavigate: (callback: (route: string) => void) => void
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}

export {}
