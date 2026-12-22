// /api/desktop-sync/* routes: what a paired desktop needs beyond the normal data API.
// The caller (main.ts web server) has already applied the localhost + Tailscale socket gate.

import type http from 'node:http'

export interface DesktopPeerDeps {
  /** Whether this address belongs to the desktop the installer paired with this one. */
  isPaired(address: string): boolean
  readBody(req: http.IncomingMessage, res: http.ServerResponse): Promise<string | null>
  /** Writes any record, managed ones included, only when the revision still matches. */
  save(key: string, data: unknown, baseRev: string | null): Promise<{ ok: boolean; conflict?: boolean }>
  listMedia(): Promise<string[]>
}

export async function handleDesktopPeerRequest(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: DesktopPeerDeps): Promise<boolean> {
  if (!url.pathname.startsWith('/api/desktop-sync/')) return false
  const json = (status: number, value: unknown) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(value))
  }
  // Managed records are closed to every other device, and to web pages, which send an Origin with a write.
  if (req.headers.origin || !deps.isPaired(req.socket.remoteAddress ?? '')) { json(403, { error: 'Not the paired desktop' }); return true }
  const route = `${req.method} ${url.pathname}`
  if (route === 'GET /api/desktop-sync/media') { json(200, await deps.listMedia()); return true }
  if (route !== 'POST /api/desktop-sync/record') { json(404, { error: 'Unknown desktop sync route' }); return true }

  const raw = await deps.readBody(req, res)
  if (raw === null) return true
  let body: { key?: unknown; data?: unknown; baseRev?: unknown } | null = null
  try { body = JSON.parse(raw) } catch { /* answered below */ }
  if (!body || typeof body.key !== 'string' || body.data === undefined || (body.baseRev !== null && typeof body.baseRev !== 'string')) {
    json(400, { error: 'A record needs its key, data and base revision' })
    return true
  }
  const result = await deps.save(body.key, body.data, body.baseRev)
  json(result.ok ? 200 : result.conflict ? 409 : 400, { ok: result.ok })
  return true
}
