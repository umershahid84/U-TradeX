// Local-only visitor log for the dev server: who is opening the platform, you or someone reaching it through a tunnel / port
// forward. Used by vite.config.ts (not part of the Vercel build).
//
// - Real address: behind a tunnel (Visual Studio / VS Code "forward a port", ngrok, Cloudflare...) every request reaches the
//   server from 127.0.0.1 and the visitor's address is in X-Forwarded-For. That header is only believed when the request
//   really comes from this computer; from anywhere else it could be forged, so the connection's own address is used.
// - Each visitor (address + browser) is announced once in the terminal, and every page load is written as one JSON line to
//   data/visitors.log with the forwarded headers. Cookies and Authorization headers are never logged.
// - http://localhost:3000/__visitors (opened on this computer only) lists everyone seen since the server started.
import type { IncomingMessage } from 'node:http'
import type { Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const PROXY_HEADERS = ['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip', 'true-client-ip']
// headers worth keeping to see where a request really came from
const KEEP = [
  'x-forwarded-for', 'x-real-ip', 'forwarded', 'x-forwarded-proto', 'x-forwarded-host', 'x-forwarded-port', 'x-original-host',
  'cf-connecting-ip', 'true-client-ip', 'via', 'host', 'origin', 'referer', 'user-agent', 'accept-language',
  'sec-ch-ua', 'sec-ch-ua-platform', 'sec-ch-ua-mobile',
]

export type Who = 'local' | 'me' | 'lan' | 'external'

const headerOf = (req: IncomingMessage, name: string): string => {
  const v = req.headers[name]
  return Array.isArray(v) ? v.join(', ') : v ?? ''
}

const cleanIp = (s: string): string | null => {
  const t = s.trim().replace(/^\[|\]$/g, '').replace(/^::ffff:/, '')
  return net.isIP(t) ? t : null
}

const isPrivate = (ip: string): boolean =>
  /^(10\.|192\.168\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) || ip === '::1' || /^f[cd]/i.test(ip) || /^fe80/i.test(ip)

/** The visitor's address and whether the request came through a proxy / tunnel on this computer */
export const whoIs = (req: IncomingMessage, myIps: Set<string>): { ip: string; peer: string; viaProxy: boolean; who: Who } => {
  const peer = req.socket.remoteAddress ?? ''
  const fromHere = LOOPBACK.has(peer)
  const forwarded = PROXY_HEADERS.some((h) => headerOf(req, h))
  let ip = cleanIp(peer) ?? peer
  if (fromHere && forwarded) {
    const candidates = [...headerOf(req, 'x-forwarded-for').split(','), headerOf(req, 'cf-connecting-ip'), headerOf(req, 'true-client-ip'), headerOf(req, 'x-real-ip')]
    for (const c of candidates) {
      const v = cleanIp(c)
      if (v) { ip = v; break }
    }
  }
  const viaProxy = fromHere && forwarded
  let who: Who = 'external'
  if (myIps.has(ip)) who = 'me'
  else if (!viaProxy && (LOOPBACK.has(peer) || ip === '127.0.0.1' || ip === '::1')) who = 'local'
  else if (!viaProxy && isPrivate(ip)) who = 'lan'
  return { ip, peer, viaProxy, who }
}

/** "Safari on iPhone", "Chrome on Windows"... from the User-Agent (a hint, not a reliable device identity) */
export const describeAgent = (ua: string): string => {
  if (!ua) return 'unknown browser'
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : 'unknown system'
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\/|Opera/.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\/|CriOS/.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /curl\//.test(ua) ? 'curl' : 'browser'
  return `${browser} on ${os}`
}

interface Visitor {
  ip: string
  who: Who
  agent: string
  userAgent: string
  viaProxy: boolean
  firstSeen: string
  lastSeen: string
  requests: number
  pageLoads: number
  lastPath: string
}

const stamp = () => new Date().toLocaleString('sv-SE') // 2026-12-16 10:15:03

export const visitorLog = (opts: { myIps?: string[]; file?: string } = {}): Plugin => {
  const myIps = new Set((opts.myIps ?? []).map((s) => s.trim()).filter(Boolean))
  const file = opts.file ?? path.join('data', 'visitors.log')
  const visitors = new Map<string, Visitor>()
  const write = (row: object) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, JSON.stringify(row) + '\n')
    } catch {
      /* the log is a convenience: never break the app */
    }
  }

  return {
    name: 'visitor-log',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '/'
        const { ip, peer, viaProxy, who } = whoIs(req, myIps)

        // the list of visitors: only for someone opening the platform directly on this computer
        if (url.split('?')[0] === '/__visitors') {
          if (who !== 'local' && who !== 'me') {
            res.statusCode = 404
            res.end('Not found')
            return
          }
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ since: startedAt, visitors: [...visitors.values()].sort((a, b) => (a.lastSeen < b.lastSeen ? 1 : -1)) }, null, 2))
          return
        }

        const userAgent = headerOf(req, 'user-agent')
        const key = `${ip}|${userAgent}`
        const isPage = req.method === 'GET' && (url === '/' || url.startsWith('/?') || url.startsWith('/index.html')) && headerOf(req, 'accept').includes('text/html')
        const now = stamp()
        let v = visitors.get(key)
        if (!v) {
          v = { ip, who, agent: describeAgent(userAgent), userAgent, viaProxy, firstSeen: now, lastSeen: now, requests: 0, pageLoads: 0, lastPath: url }
          visitors.set(key, v)
          const tag = who === 'external' ? '\x1b[33mEXTERNAL\x1b[0m' : who === 'me' ? '\x1b[36mME\x1b[0m' : who.toUpperCase()
          console.log(`[visitor] ${tag} ${ip} · ${v.agent}${viaProxy ? ' · through a tunnel/proxy' : ''} · first request ${req.method} ${url.split('?')[0]}`)
        }
        v.requests++
        v.lastSeen = now
        v.lastPath = url
        if (isPage) {
          v.pageLoads++
          const h: Record<string, string> = {}
          for (const name of KEEP) {
            const val = headerOf(req, name)
            if (val) h[name] = val
          }
          write({ time: now, who, ip, peer, method: req.method, path: url, headers: h })
        }
        next()
      })
    },
  }
}

const startedAt = stamp()
