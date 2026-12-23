// Which data APIs the app uses: Moomoo (OpenD), Schwab, or both. Chosen in the app (top bar > Data) and kept in data/sources.json.
import fs from 'node:fs';
import path from 'node:path';

export interface SourceChoice { moomoo: boolean; schwab: boolean }

export class SourceSettings {
  private v: SourceChoice;
  constructor(private file = path.join(process.cwd(), 'data', 'sources.json'), defaults: SourceChoice = { moomoo: true, schwab: true }) {
    this.v = defaults;
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      this.v = { moomoo: j.moomoo !== false, schwab: j.schwab !== false };
    } catch { /* first run: both on (each only works once it is set up) */ }
  }
  get(): SourceChoice { return { ...this.v }; }
  set(next: Partial<SourceChoice>) {
    const merged = { ...this.v, ...next };
    if (!merged.moomoo && !merged.schwab) throw new Error('Keep at least one data source selected');
    this.v = merged;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.v, null, 2));
  }
}

/** /api/sources: local-only (refused through a tunnel or from another computer) */
export function handleSourcesAdmin(
  settings: SourceSettings,
  info: { moomooConfigured: boolean; moomooConnected: () => boolean; schwabConnected: () => boolean; schwabConfigured: () => boolean },
  method: string,
  bodyText: string,
  headers: Record<string, any>,
  remote: string | undefined
): { status: number; body: unknown } {
  const local = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(remote ?? '') && !headers['x-forwarded-for'] && !headers['cf-connecting-ip'];
  if (!local) return { status: 403, body: { error: 'Data sources can only be changed on the computer running the app' } };
  const view = () => {
    const s = settings.get();
    return {
      moomoo: { available: info.moomooConfigured, on: s.moomoo && info.moomooConfigured, connected: info.moomooConfigured && info.moomooConnected() },
      schwab: { available: info.schwabConnected(), configured: info.schwabConfigured(), on: s.schwab && info.schwabConnected(), connected: info.schwabConnected() },
    };
  };
  try {
    if (method === 'POST') {
      const d = bodyText ? JSON.parse(bodyText) : {};
      if (d.moomoo === true && !info.moomooConfigured) throw new Error('Moomoo is not set up on this computer (MOOMOO_ENABLED=true in .env.local, and OpenD running)');
      if (d.schwab === true && !info.schwabConnected()) throw new Error('Log in to Schwab first (Data menu > Schwab login)');
      const next: Partial<SourceChoice> = {};
      if (typeof d.moomoo === 'boolean') next.moomoo = d.moomoo;
      if (typeof d.schwab === 'boolean') next.schwab = d.schwab;
      // the saved choice must leave something that works
      const eff = { moomoo: (next.moomoo ?? settings.get().moomoo) && info.moomooConfigured, schwab: (next.schwab ?? settings.get().schwab) && info.schwabConnected() };
      if (!eff.moomoo && !eff.schwab) throw new Error('Keep at least one data source selected');
      settings.set(next);
    }
    return { status: 200, body: view() };
  } catch (e) {
    return { status: 400, body: { error: e instanceof Error ? e.message : String(e) } };
  }
}
