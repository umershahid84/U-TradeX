// Everything under /api on the user's own computer: the same code serves the local app (vite.config.ts) and the data bridge for
// the hosted site (bridge.ts). Read-only market data; the Schwab keys and logins it uses never leave this computer.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { MoomooQuoteClient, withMoomoo, type MoomooConfig } from './moomoo'
import type { createPoliticiansRoute } from './politicians'
import { SchwabClient, withSchwab, withSchwabOnly, handleSchwabAdmin } from './schwab'
import { SourceSettings, handleSourcesAdmin } from './sources'
import { handleStream } from './stream'
import { errText } from './transport'

type RouteFn = Parameters<typeof withMoomoo>[0]

export interface LocalApiOptions {
  /** Null while Moomoo is not set up (or its OpenD is not running) */
  moomoo: () => { client: MoomooQuoteClient; cfg: MoomooConfig } | null
  schwab: SchwabClient
  sources: SourceSettings
  politicians: ReturnType<typeof createPoliticiansRoute>
  /** Answers what neither Moomoo nor Schwab does */
  base: RouteFn
}

const MAX_BODY = 64 * 1024
export const readBody = async (req: IncomingMessage): Promise<string> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw new Error('Request too large')
    chunks.push(c as Buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export const sendJson = (res: ServerResponse, status: number, body: unknown) => {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

/** Handles a request whose url has the /api prefix already removed */
export const createLocalApi = ({ moomoo, schwab, sources, politicians, base }: LocalApiOptions) => {
  // the wrappers keep small caches, so they are made once for each Moomoo client
  let made: { m: ReturnType<LocalApiOptions['moomoo']>; both: RouteFn; moomooOnly: RouteFn } | null = null
  const schwabOnly = withSchwabOnly(schwab)
  const withM = (m: NonNullable<ReturnType<LocalApiOptions['moomoo']>>) => {
    if (made?.m !== m) {
      const moomooOnly = withMoomoo(base, m.client, m.cfg)
      made = { m, moomooOnly, both: withSchwab(moomooOnly, schwab) }
    }
    return made!
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const query = Object.fromEntries(url.searchParams)
      const m = moomoo()
      // the choice made in the Data menu: Moomoo only, Schwab only, or both (a source that is not set up is skipped)
      const useMoomoo = !!m && (sources.get().moomoo || !schwab.connected)
      const useSchwab = schwab.connected && (sources.get().schwab || !m)

      // live prices pushed from OpenD (Moomoo only); without Moomoo the browser keeps polling
      if (url.pathname === '/stream') {
        if (!m || !useMoomoo) return sendJson(res, 404, { error: 'Unknown endpoint: /stream' })
        return await handleStream(m.client, req, res, query)
      }
      // the Schwab setup screen (app key, login)
      if (url.pathname.startsWith('/schwab/')) {
        const r = await handleSchwabAdmin(schwab, url.pathname.slice(8), req.method ?? 'GET', await readBody(req), req.headers, req.socket.remoteAddress)
        return sendJson(res, r.status, r.body)
      }
      // which data APIs are used (Moomoo, Schwab or both)
      if (url.pathname === '/sources') {
        const info = { moomooConfigured: !!m, moomooConnected: () => !!m?.client.connected, schwabConnected: () => schwab.connected, schwabConfigured: () => schwab.configured }
        const r = handleSourcesAdmin(sources, info, req.method ?? 'GET', await readBody(req), req.headers, req.socket.remoteAddress)
        return sendJson(res, r.status, r.body)
      }
      // politicians' trades (Alpha Vantage key and disk cache stay on this computer)
      if (url.pathname === '/politicians' || url.pathname === '/politicians/list') {
        const r = await politicians(url.pathname, query)
        return sendJson(res, r.status, r.body)
      }
      const route = m && useMoomoo ? (useSchwab ? withM(m).both : withM(m).moomooOnly) : useSchwab ? schwabOnly : base
      const r = await route(url.pathname, query)
      sendJson(res, r.status, r.body)
    } catch (e) {
      if (!res.headersSent) sendJson(res, 500, { error: errText(e) })
      else res.end()
    }
  }
}
