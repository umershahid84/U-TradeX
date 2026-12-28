// Phone access: asks the Tailscale program on this computer to pass one private https address on to the data bridge. Only devices in the
// user's own Tailscale network can open that address. Tailscale can also publish things to the whole internet ("Funnel"), but only on
// ports 443, 8443 and 10000: the port used here is none of those, and the bridge refuses such visitors as well.
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const find = (): string => {
  const places = process.platform === 'win32'
    ? [`${process.env.ProgramFiles ?? 'C:\\Program Files'}\\Tailscale\\tailscale.exe`]
    : ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', '/usr/bin/tailscale']
  return places.find((p) => fs.existsSync(p)) ?? 'tailscale'
}

/** Runs it with fixed arguments (no shell). `until` ends the wait early, once the output says enough. */
const run = (cmd: string, args: string[], ms: number, until?: RegExp): Promise<{ code: number | null; out: string; missing?: boolean }> =>
  new Promise((resolve) => {
    let out = ''
    let done = false
    const child = spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const end = (code: number | null, missing = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      child.kill()
      resolve({ code, out, missing })
    }
    const timer = setTimeout(() => end(null), ms)
    const add = (d: Buffer) => { out = (out + d.toString('utf8')).slice(-2_000_000); if (until?.test(out)) end(null) }
    child.stdout.on('data', add)
    child.stderr.on('data', add)
    child.on('error', () => end(null, true))
    child.on('close', (code) => end(code))
  })

const APPROVE = /https:\/\/login\.tailscale\.com\/\S+/

export class Tailscale {
  constructor(private cmd?: string) {}
  private get program() { return this.cmd ?? find() }

  /** This computer's name in the user's Tailscale network, and the account it belongs to */
  private async me(): Promise<{ host: string; login: string }> {
    const r = await run(this.program, ['status', '--json', '--peers=false'], 10_000)
    if (r.missing) throw new Error('Tailscale is not installed on this computer. Install it from tailscale.com/download, sign in, then try again.')
    let s: any
    try { s = JSON.parse(r.out.slice(r.out.indexOf('{'))) } catch { throw new Error('Tailscale does not answer on this computer. Open Tailscale, sign in, then try again.') }
    if (s.BackendState !== 'Running') throw new Error(s.BackendState === 'Stopped' ? 'Tailscale is switched off on this computer. Connect it, then try again.' : 'Tailscale is not signed in on this computer. Open it, sign in, then try again.')
    const host = String(s.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase()
    if (!/\.ts\.net$/.test(host)) throw new Error('This computer has no Tailscale name yet. Switch on MagicDNS on the DNS page of the Tailscale admin console, then try again.')
    const login = s.Self?.Tags?.length ? '' : String(s.User?.[String(s.Self?.UserID)]?.LoginName ?? '')
    return { host, login }
  }

  /** Switches the private address on. It stays on after a restart. `approve`: the user must first allow it on that Tailscale page. */
  async share(port: number): Promise<{ host: string; login: string } | { approve: string }> {
    const me = await this.me()
    const r = await run(this.program, ['serve', '--bg', '--yes', `--https=${port}`, `http://127.0.0.1:${port}`], 40_000, APPROVE)
    const link = r.code === 0 ? null : APPROVE.exec(r.out)
    if (link) return { approve: link[0] }
    if (r.code !== 0) throw new Error(`Tailscale could not switch it on: ${r.out.trim().slice(-300) || 'no answer'}`)
    return me
  }

  async unshare(port: number): Promise<void> {
    await run(this.program, ['serve', '--yes', `--https=${port}`, 'off'], 10_000)
  }
}
