// U-TradeX data bridge: a small program each user of the hosted site runs on their own computer. The site (in the browser) asks it
// for prices at http://127.0.0.1:8181; it gets them from that user's own Schwab developer app and/or Moomoo OpenD.
//
//  - Schwab keys and logins are stored only here, in ~/.u-tradex. They are never sent to the site, Vercel or Supabase.
//  - It listens on this computer only (127.0.0.1), answers only the site it was made for, and only after pairing with a code.
//  - Phone access is off until the user switches it on. Tailscale then passes requests of the user's own devices on to it (tailscale.ts);
//    those can read prices after pairing, and nothing else: no setting or login can be changed from another device.
//  - Read-only market data: it cannot place an order anywhere.
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { autoStartOn, setAutoStart, bridgeStatus, keepRunning, manage, startBackground, stopBridge, writeControl } from './bridgeControl'
import { createLocalApi, readBody, sendJson } from './apiRouter'
import { MoomooQuoteClient, type MoomooConfig } from './moomoo'
import { createPoliticiansRoute } from './politicians'
import { SchwabClient, startCallbackServer } from './schwab'
import { SourceSettings } from './sources'
import { Tailscale } from './tailscale'

declare const __SITE_ORIGINS__: string[] | undefined
declare const __BRIDGE_VERSION__: string | undefined

const HOST = '127.0.0.1'
const MAX_PAIRINGS = 20
const TOO_MANY = 5
const LOCK_MS = 60_000

interface Saved { pairings: { hash: string; origin: string; at: number; remote?: boolean }[]; alphaKey?: string; phone?: { host: string; login: string } }
export interface BridgeOptions { port?: number; dir?: string; origins: string[]; opend?: { host: string; port: number }; log?: (s: string) => void; callback?: boolean; background?: boolean; onStop?: () => void; tailscale?: string }

const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex')
const same = (a: string, b: string) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b))
// no 0/O or 1/I/L: the code is read from one window and typed in another
const newCode = () => Array.from({ length: 8 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[crypto.randomInt(31)]).join('')
const showCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`

const portOpen = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect({ host, port })
  const done = (v: boolean) => { s.destroy(); resolve(v) }
  s.setTimeout(1000, () => done(false))
  s.once('connect', () => done(true))
  s.once('error', () => done(false))
})

export async function startBridge(o: BridgeOptions) {
  const port = o.port ?? 8181
  const dir = o.dir ?? path.join(os.homedir(), '.u-tradex')
  const log = o.log ?? ((s: string) => console.log(s))
  const version = typeof __BRIDGE_VERSION__ === 'string' ? __BRIDGE_VERSION__ : 'dev'
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })

  const file = path.join(dir, 'bridge.json')
  let saved: Saved = { pairings: [] }
  try { saved = { pairings: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) } } catch { /* first run */ }
  const persist = () => fs.writeFileSync(file, JSON.stringify(saved, null, 2), { mode: 0o600 })

  const schwab = new SchwabClient(path.join(dir, 'schwab.json'))
  const callback = o.callback === false ? null : await startCallbackServer(schwab, dir)

  // Moomoo is used whenever its OpenD program is running here; nothing to configure
  const cfg: MoomooConfig = { host: o.opend?.host ?? HOST, port: o.opend?.port ?? 11111, protocol: 'tcp', ssl: false, only: true }
  const moomoo = { client: new MoomooQuoteClient(cfg), cfg }
  let opend = false
  const probe = async () => {
    const up = moomoo.client.connected || (await portOpen(cfg.host, cfg.port))
    if (up !== opend) log(up ? 'Moomoo OpenD found on this computer.' : 'Moomoo OpenD is not running.')
    opend = up
  }
  await probe()
  const probing = setInterval(() => void probe(), 10_000)

  const api = createLocalApi({
    moomoo: () => (opend ? moomoo : null),
    schwab,
    sources: new SourceSettings(path.join(dir, 'sources.json')),
    politicians: createPoliticiansRoute(() => saved.alphaKey, dir, 'Add your Alpha Vantage key under Data > Data bridge.'),
    // no other source: a price comes from the user's own account or not at all
    base: async () => ({ status: 503, body: { error: 'No data source is connected: log in to Schwab (Data menu), or start Moomoo OpenD on this computer' } }),
  })

  let code = newCode()
  let wrong = 0
  let lockedUntil = 0
  // in the background there is no window: the menu asks for the code instead, and it stays out of the log file
  const announce = () => o.background || log(`\n  Pairing code:  ${showCode(code)}\n`)

  const tailscale = new Tailscale(o.tailscale)
  const phoneView = () => (saved.phone ? { on: true, address: `${saved.phone.host}:${port}`, code: showCode(code) } : { on: false })

  const controlKey = crypto.randomBytes(32).toString('base64url')

  const server = http.createServer(async (req, res) => {
    try {
      // a web page that points its own name at this computer (DNS rebinding) sends that name here
      const here = req.headers.host === `${HOST}:${port}` || req.headers.host === `localhost:${port}`
      // anything passed on by another program came from another device
      const remote = !here || Object.keys(req.headers).some((h) => h.startsWith('x-forwarded-') || h.startsWith('tailscale-'))
      if (remote) {
        const address = saved.phone && `${saved.phone.host}:${port}`
        if (!address || (req.headers['x-forwarded-host'] ?? req.headers.host) !== address || (!here && req.headers.host !== address)) return sendJson(res, 403, { error: 'Wrong host' })
        // Tailscale names the account of the device, and removes such a header from the request itself
        const who = String(req.headers['tailscale-user-login'] ?? '')
        const mineToo = req.headers['tailscale-funnel-request'] === undefined && !!who && (!saved.phone!.login || who.toLowerCase() === saved.phone!.login.toLowerCase())
        // the site may read why
        if (!mineToo && req.headers.origin && o.origins.includes(req.headers.origin)) res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
        if (!mineToo) return sendJson(res, 403, { error: 'This device uses another Tailscale account than the computer' })
      }
      const origin = req.headers.origin
      const url = new URL(req.url ?? '/', `http://${HOST}`)
      // this user's own bridge menu (bridgeControl.ts): needs the key from control.json, and a browser's page can never get here
      if (!remote && !origin && req.method === 'POST' && url.pathname.startsWith('/local/')) {
        if (!same(sha(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''), sha(controlKey))) return sendJson(res, 403, { error: 'Not allowed' })
        if (url.pathname === '/local/code') return sendJson(res, 200, { code: showCode(code) })
        if (url.pathname === '/local/stop') {
          sendJson(res, 200, { ok: true })
          setTimeout(() => o.onStop?.(), 50)
          return
        }
      }
      if (!origin && url.pathname === '/') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.end(`U-TradeX data bridge ${version} is running. Go back to ${o.origins[0]} and enter the pairing code from its window.`)
        return
      }
      if (!origin || !o.origins.includes(origin)) return sendJson(res, 403, { error: 'This bridge does not serve that site' })
      res.setHeader('Access-Control-Allow-Origin', origin)
      res.setHeader('Vary', 'Origin')
      res.setHeader('Cache-Control', 'no-store')
      if (req.method === 'OPTIONS') {
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST')
        res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
        // Chrome asks before a public site may reach this computer
        res.setHeader('Access-Control-Allow-Private-Network', 'true')
        res.setHeader('Access-Control-Max-Age', '7200')
        res.statusCode = 204
        res.end()
        return
      }

      // an EventSource cannot send a header, so the live stream alone carries the token in its address
      const stream = url.pathname === '/api/stream'
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? (stream ? url.searchParams.get('token') : null) ?? ''
      const mine = token ? saved.pairings.find((p) => p.origin === origin && !!p.remote === remote && same(p.hash, sha(token))) : undefined

      if (url.pathname === '/health') return sendJson(res, 200, { app: 'u-tradex-bridge', version, paired: !!mine })
      if (url.pathname === '/pair' && req.method === 'POST') {
        if (Date.now() < lockedUntil) return sendJson(res, 429, { error: 'Too many wrong codes. Wait a minute, then use the new code in the bridge window.' })
        const given = String(JSON.parse((await readBody(req)) || '{}').code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
        if (!same(sha(given), sha(code))) {
          if (++wrong >= TOO_MANY) {
            wrong = 0
            lockedUntil = Date.now() + LOCK_MS
            code = newCode()
            log('Five wrong pairing codes: here is a new one.')
            announce()
          }
          return sendJson(res, 403, { error: 'That is not the code shown in the bridge window' })
        }
        wrong = 0
        const t = crypto.randomBytes(32).toString('base64url')
        saved.pairings = [...saved.pairings, { hash: sha(t), origin, at: Date.now(), ...(remote ? { remote } : {}) }].slice(-MAX_PAIRINGS)
        persist()
        // a code works once
        code = newCode()
        log(`Paired with ${remote ? 'another device' : origin}. To pair another browser, use the new code:`)
        announce()
        return sendJson(res, 200, { token: t })
      }
      if (!mine) return sendJson(res, 401, { error: 'Not paired with this browser yet' })

      if (url.pathname === '/unpair' && req.method === 'POST') {
        saved.pairings = saved.pairings.filter((p) => p !== mine)
        persist()
        return sendJson(res, 200, { ok: true })
      }
      if (remote) {
        // the Data menu may show what is connected; changing it is for the computer itself
        const view = req.method === 'GET' && (url.pathname === '/api/sources' || url.pathname === '/api/schwab/status')
        const admin = !url.pathname.startsWith('/api/') || url.pathname === '/api/sources' || url.pathname.startsWith('/api/schwab/')
        if (admin && !view) return sendJson(res, 403, { error: 'Change this on the computer that runs the data bridge' })
        if (view) for (const h of Object.keys(req.headers)) if (h.startsWith('x-forwarded-')) delete req.headers[h]
      }
      if (url.pathname === '/phone') {
        if (req.method === 'POST') {
          if (JSON.parse((await readBody(req)) || '{}').on === true) {
            const r = await tailscale.share(port)
            if ('approve' in r) return sendJson(res, 200, { on: false, approve: r.approve })
            saved.phone = r
          } else {
            // the phones paired so far are forgotten, whether or not Tailscale answers
            delete saved.phone
            saved.pairings = saved.pairings.filter((p) => !p.remote)
            persist()
            await tailscale.unshare(port)
          }
          persist()
        }
        return sendJson(res, 200, phoneView())
      }
      if (url.pathname === '/settings') {
        if (req.method === 'POST') {
          const key = JSON.parse((await readBody(req)) || '{}').alphaKey
          if (typeof key === 'string') { saved.alphaKey = key.trim() || undefined; persist() }
        }
        return sendJson(res, 200, { alphaKey: !!saved.alphaKey })
      }
      if (url.pathname.startsWith('/api/')) {
        url.searchParams.delete('token')
        req.url = url.pathname.slice(4) + url.search
        return await api(req, res)
      }
      sendJson(res, 404, { error: 'Unknown endpoint' })
    } catch (e) {
      if (!res.headersSent) sendJson(res, 400, { error: e instanceof Error ? e.message : String(e) })
    }
  })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(port, HOST, resolve) })
  writeControl(dir, { port, key: controlKey, background: !!o.background, version })
  log(`U-TradeX data bridge ${version}, for ${o.origins.join(', ')}`)
  log(`${o.background ? '' : 'Keep this window open while you use the site. '}Your keys are kept in ${dir}.`)
  announce()
  return {
    code: () => code,
    close: () => { clearInterval(probing); callback?.close(); moomoo.client.close(); server.closeAllConnections(); server.close() },
  }
}

const main = async () => {
  const args = process.argv.slice(2)
  const all = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]] : []))
  const built = typeof __SITE_ORIGINS__ === 'undefined' ? [] : __SITE_ORIGINS__
  const origins = [...new Set([...all('--origin').map((x) => new URL(x).origin), ...built])]
  if (!origins.length) throw new Error('Say which site this is for: --origin https://your-site.vercel.app')
  const dir = path.join(os.homedir(), '.u-tradex')
  const port = 8181
  const pass = all('--origin').flatMap((x) => ['--origin', x])
  if (args.includes('--manage') || args.includes('--menu')) return manage(dir, port, typeof __BRIDGE_VERSION__ === 'string' ? __BRIDGE_VERSION__ : 'dev', pass, args.includes('--manage'))
  if (args.includes('--start')) return startBackground(dir, port, pass)
  if (args.includes('--stop')) return void console.log((await stopBridge(dir, port)) ? 'Stopped.' : 'It was not running.')
  if (args.includes('--code')) {
    const s = await bridgeStatus(dir, port)
    return void console.log(s.state === 'ours' ? `Pairing code:  ${s.code}` : 'The data bridge is not running.')
  }
  const background = args.includes('--background')
  if (!background) {
    // a new download takes over from an older bridge that still runs, also one without a window
    const s = await bridgeStatus(dir, port)
    const mine = typeof __BRIDGE_VERSION__ === 'string' ? __BRIDGE_VERSION__ : 'dev'
    if (s.state === 'ours' && s.control.version !== mine) {
      console.log('An older data bridge is running: stopping it.')
      await stopBridge(dir, port)
      // the one that starts with Windows is updated too
      if (autoStartOn()) setAutoStart(true)
    }
  }
  const running = await startBridge({ origins, background, onStop: () => { running.close(); console.log('Stopped.'); process.exit(0) } })
  if (background) keepRunning(dir, pass, running.close)
}

if (process.env.BRIDGE_TEST !== '1') {
  main().then(() => {
    if (process.argv.some((a) => a === '--manage' || a === '--menu' || a === '--start')) process.exit(0)
  }).catch((e) => {
    console.error(e?.code === 'EADDRINUSE' ? 'The data bridge is already running, in another window or in the background (port 8181 is in use).' : e instanceof Error ? e.message : e)
    process.exit(1)
  })
}
