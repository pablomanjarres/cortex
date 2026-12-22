import { app, Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { encryptAndWriteAsync, readAndDecryptAsync } from './crypto.js'
import { refreshCalendarCache } from './calendar.js'
import { peerMedia, resolvePeer, syncMedia, syncRecords, type Baseline, type Choice, type DesktopStore } from './desktop-sync.js'

const SYNC_EVERY = 2 * 60_000
const FULL_EVERY = 30 * 60_000

let icon: Tray | undefined
let running = false
let lastFull = 0
let lastCalendar = 0
let savedCheckpoint = ''
/** Copies picked in the tray, waiting for the next pass that reaches the other computer. */
const choices: Record<string, Choice> = {}
/** Media that could not be copied. Tried again on full passes. */
const failedMedia = new Set<string>()

const recordName = (key: string) => key.replace(/^cortex-/, '').replaceAll('-', ' ')

// The local API stays up when the dashboard is closed. Obsidian may be the only client.
export async function startWindowsDesktop(store: DesktopStore, open: () => void) {
  const root = app.getPath('userData')
  const pairing = path.join(root, 'desktop-peer.json')
  const checkpoint = path.join(root, 'desktop-sync.enc')
  const peer = fs.existsSync(pairing) ? JSON.parse(await fs.promises.readFile(pairing, 'utf8')).id : null

  const menu = (status: string, conflicts: string[] = []) => {
    const pick = (key: string, choice: Choice, label: string): MenuItemConstructorOptions =>
      ({ label, click: () => { choices[key] = choice; void sync(true) } })
    const settle = (key: string): MenuItemConstructorOptions => ({
      label: recordName(key),
      submenu: [pick(key, 'here', "Keep this computer's copy"), pick(key, 'there', "Keep the other computer's copy")],
    })
    icon?.setToolTip('Cortex · ' + status)
    icon?.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Cortex', click: open },
      { label: status, enabled: false },
      ...(conflicts.length ? [{ label: 'Changed on both computers', submenu: conflicts.map(settle) }] : []),
      ...(peer ? [{ label: 'Sync now', click: () => { void sync(true) } }] : []),
      { type: 'separator' },
      { label: 'Quit Cortex', click: () => app.quit() },
    ]))
  }

  const loadState = async (): Promise<Baseline> => {
    const saved = fs.existsSync(checkpoint) ? JSON.parse(await readAndDecryptAsync(checkpoint)) : {}
    const state: Baseline = { peer, hashes: {}, values: {}, media: [], conflicts: [], ...saved }
    if (state.peer !== peer) throw new Error('This computer was paired with a different one')
    return state
  }

  const saveState = async (state: Baseline) => {
    const text = JSON.stringify(state)
    if (text === savedCheckpoint) return
    await encryptAndWriteAsync(checkpoint, text)
    savedCheckpoint = text
  }

  const sync = async (force = false, withMedia = true) => {
    if (!peer || running) return
    running = true
    let conflicts: string[] = []
    try {
      const origin = await resolvePeer(peer).catch(() => null)
      if (!origin) { menu('Working offline'); return }
      const state = await loadState()
      conflicts = state.conflicts
      const now = Date.now()
      if (force || now - lastCalendar > FULL_EVERY) {
        void refreshCalendarCache(origin).then(() => { lastCalendar = now }).catch(() => {
          console.warn('[Cortex] Calendar refresh unavailable. Keeping the saved copy.')
        })
      }
      const picked = { ...choices }
      const full = force || Object.keys(picked).length > 0 || now - lastFull > FULL_EVERY
      if (full) failedMedia.clear()
      const media = await peerMedia(origin)
      await syncRecords(origin, store.records, state, { full, choices: picked, older: !media }).catch(async (error: unknown) => {
        // Keep what was agreed before the cut. The first download only counts once it is complete.
        if (fs.existsSync(checkpoint)) await saveState(state)
        throw error
      })
      for (const [key, choice] of Object.entries(picked)) if (choices[key] === choice) delete choices[key]
      if (full) lastFull = now
      conflicts = state.conflicts
      await saveState(state)
      if (media && withMedia) await syncMedia(origin, media, store.media, state, failedMedia).finally(() => saveState(state))
      const synced = 'Synced at ' + new Date().toLocaleTimeString() + (failedMedia.size ? `. Files not copied: ${failedMedia.size}` : '')
      menu(conflicts.length ? `${conflicts.length} changed on both computers`
        : media ? synced : synced + '. Update Cortex on both computers to sync the rest', conflicts)
    } catch (error) {
      // The other computer can go away mid-sync. Local records stay usable either way.
      console.warn('[Cortex] Desktop sync stopped:', error)
      menu('Sync stopped. Your records here still work', conflicts)
    } finally { running = false }
  }

  icon = new Tray(nativeImage.createFromPath(path.join(import.meta.dirname, '../dist/icons/icon-192.png')).resize({ width: 32, height: 32 }))
  icon.on('click', open)
  menu(peer ? 'Connecting' : 'Local storage')
  if (!peer) return
  // Only initial pairing needs the other device. Never seed defaults over an incomplete download.
  if (!fs.existsSync(checkpoint)) {
    await sync(false, false)
    if (!fs.existsSync(checkpoint)) throw new Error('First sync failed')
  }
  void sync()
  setInterval(() => { void sync() }, SYNC_EVERY).unref()
}
