// Running the data bridge without a window: start it in the background, stop it, show its pairing code, and start it with Windows.
// The running bridge writes a random key to ~/.u-tradex/control.json; only programs of the same user can read it, so only they can
// ask for the code or stop the bridge. Web pages cannot.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import readline from 'node:readline/promises'

const HOST = '127.0.0.1'
const LOG_MAX = 2_000_000
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

export interface Control { port: number; key: string; background: boolean; version: string }
const controlFile = (dir: string) => path.join(dir, 'control.json')
export const logFile = (dir: string) => path.join(dir, 'bridge.log')
export const writeControl = (dir: string, c: Control) => fs.writeFileSync(controlFile(dir), JSON.stringify(c), { mode: 0o600 })
const readControl = (dir: string): Control | null => {
  try { return JSON.parse(fs.readFileSync(controlFile(dir), 'utf8')) } catch { return null }
}

const ask = (port: number, method: string, pathname: string, key = ''): Promise<{ status: number; text: string } | null> =>
  new Promise((resolve) => {
    const req = http.request({ host: HOST, port, path: pathname, method, timeout: 3000, headers: key ? { Authorization: `Bearer ${key}` } : {} }, (res) => {
      let text = ''
      res.on('data', (d) => (text += d))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
    })
    req.on('timeout', () => req.destroy())
    req.on('error', () => resolve(null))
    req.end()
  })

/** none: nothing is listening; ours: a bridge this user can control; other: something else (or an older bridge) has the port */
export const bridgeStatus = async (dir: string, port: number): Promise<{ state: 'none' | 'other' } | { state: 'ours'; control: Control; code: string }> => {
  const control = readControl(dir)
  if (control?.port === port) {
    const r = await ask(port, 'POST', '/local/code', control.key)
    const code = r?.status === 200 ? /"code":"([A-Z0-9-]+)"/.exec(r.text)?.[1] : undefined
    if (code) return { state: 'ours', control, code }
  }
  return { state: (await ask(port, 'GET', '/')) ? 'other' : 'none' }
}

const OTHER = 'An older data bridge, or another program, is using port 8181. Close its window first, then try again.'

export const stopBridge = async (dir: string, port: number): Promise<boolean> => {
  const s = await bridgeStatus(dir, port)
  if (s.state === 'none') return false
  if (s.state === 'other') throw new Error(OTHER)
  await ask(port, 'POST', '/local/stop', s.control.key)
  for (let i = 0; i < 50; i++) {
    if (!(await ask(port, 'GET', '/'))) return true
    await wait(100)
  }
  throw new Error('The data bridge did not stop')
}

const launch = (dir: string, args: string[], freshLog = true) => {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  // a fresh log for each start (kept after a crash); append mode, so that it can be emptied while the bridge runs
  if (freshLog) fs.writeFileSync(logFile(dir), '', { mode: 0o600 })
  const out = fs.openSync(logFile(dir), 'a')
  // detached: no console window on Windows, and it outlives the window that started it
  const child = spawn(process.execPath, [process.argv[1], '--background', ...args], { detached: true, windowsHide: true, stdio: ['ignore', out, out], cwd: dir })
  child.on('error', () => undefined)
  child.unref()
  fs.closeSync(out)
}

/** Starts the bridge without a window. Does nothing when it already runs. */
export const startBackground = async (dir: string, port: number, args: string[]) => {
  const before = await bridgeStatus(dir, port)
  if (before.state === 'ours') return
  if (before.state === 'other') throw new Error(OTHER)
  launch(dir, args)
  for (let i = 0; i < 100; i++) {
    await wait(200)
    if ((await bridgeStatus(dir, port)).state === 'ours') return
  }
  throw new Error(`The data bridge did not start. Details: ${logFile(dir)}`)
}

/** In the background nobody sees a crash: note it, start again (not in a loop) and keep the log small */
export const keepRunning = (dir: string, args: string[], stop: () => void) => {
  const since = Date.now()
  const crashed = (e: unknown) => {
    console.error(new Date().toISOString(), 'The data bridge failed:', e)
    stop()
    setTimeout(() => {
      if (Date.now() - since > 60_000) launch(dir, args, false)
      process.exit(1)
    }, 500)
  }
  process.once('uncaughtException', crashed)
  process.once('unhandledRejection', crashed)
  setInterval(() => {
    try { if (fs.statSync(logFile(dir)).size > LOG_MAX) fs.truncateSync(logFile(dir)) } catch { /* no log */ }
  }, 600_000).unref()
}

// ---- Windows: start at sign-in ----
const programs = () => {
  if (!process.env.APPDATA) throw new Error('Starting automatically is only available on Windows')
  return path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
}
const startupFile = () => path.join(programs(), 'Startup', 'U-TradeX data bridge.bat')
const menuFile = () => path.join(programs(), 'U-TradeX data bridge.bat')
const bat = (lines: string[]) => ['@echo off', ...lines, ''].join('\r\n')
/** %USERPROFILE% instead of the full path: a batch file cannot hold every letter a user name may have */
const appPath = () => `"%USERPROFILE%\\.u-tradex\\${path.basename(process.argv[1])}"`

export const autoStartOn = () => { try { return fs.existsSync(startupFile()) } catch { return false } }
export const setAutoStart = (on: boolean) => {
  if (!on) return fs.rmSync(startupFile(), { force: true })
  fs.mkdirSync(path.dirname(startupFile()), { recursive: true })
  fs.writeFileSync(startupFile(), bat([`if exist ${appPath()} start "U-TradeX data bridge" /min node ${appPath()} --start`]))
  // the same menu again, from the Start menu
  fs.writeFileSync(menuFile(), bat(['title U-TradeX data bridge', `node ${appPath()} --menu`, 'if errorlevel 1 pause']))
}
const removeAll = () => { setAutoStart(false); fs.rmSync(menuFile(), { force: true }) }

/** The bridge's menu. `setUp` (the download) first switches everything on; from the Start menu it only shows what is going on. */
export const manage = async (dir: string, port: number, version: string, args: string[], setUp: boolean) => {
  const say = (s = '') => console.log(s)
  const restart = async () => { await stopBridge(dir, port); await startBackground(dir, port, args) }
  const s = await bridgeStatus(dir, port)
  if (s.state === 'other') throw new Error(OTHER)
  say('U-TradeX data bridge: runs without a window and starts when you sign in to Windows.')
  if (setUp) setAutoStart(true)
  // a bridge in a window, or an older version, is replaced
  if (setUp && (s.state === 'none' || !s.control.background || s.control.version !== version)) await restart()

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  let closed = false
  rl.once('close', () => { closed = true })
  try {
    while (!closed) {
      const now = await bridgeStatus(dir, port)
      say()
      say(now.state === 'ours' ? '  The bridge is RUNNING. You can close this window.' : '  The bridge is STOPPED.')
      say(`  Starts with Windows: ${autoStartOn() ? 'yes' : 'no'}`)
      if (now.state === 'ours') say(`\n  Pairing code:  ${now.code}   (needed once for each browser)`)
      say(`\n  1  Show a fresh status and pairing code\n  2  ${now.state === 'ours' ? 'Stop the bridge until you next sign in to Windows' : 'Start the bridge'}\n  3  ${autoStartOn() ? 'Do not start with Windows' : 'Start with Windows'}\n  4  Turn everything off and remove it from the Start menu\n  5  Close this window (the bridge keeps running)\n`)
      const pick = (await Promise.race([rl.question('Your choice: '), new Promise<string>((r) => rl.once('close', () => r('5')))])).trim()
      if (pick === '2') { if (now.state === 'ours') await stopBridge(dir, port); else await startBackground(dir, port, args) }
      else if (pick === '3') setAutoStart(!autoStartOn())
      else if (pick === '4') { await stopBridge(dir, port); removeAll(); say(`\nDone. Your keys are still in ${dir}; delete that folder to remove them too.`); return }
      else if (pick === '5') return
    }
  } finally { rl.close() }
}
