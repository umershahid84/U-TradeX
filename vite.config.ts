import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { MoomooQuoteClient, withMoomoo, type MoomooConfig } from './local/moomoo'
import { createPoliticiansRoute } from './local/politicians'
import { handleStream } from './local/stream'
import { visitorLog } from './local/visitors'
import { SourceSettings, handleSourcesAdmin } from './local/sources'
import { SchwabClient, withSchwab, withSchwabOnly, handleSchwabAdmin, startCallbackServer } from './local/schwab'

// Serves /api/* locally with the same handlers Vercel runs in production (api/_lib/market.ts).
// With MOOMOO_ENABLED=true in .env.local, live quotes come from your Moomoo account through the OpenD
// gateway on this computer (read-only; see local/moomoo.ts) and Yahoo covers everything else.
const marketApi = (moomoo: { client: MoomooQuoteClient; cfg: MoomooConfig } | null, politicians: ReturnType<typeof createPoliticiansRoute>, schwab: SchwabClient, sources: SourceSettings): Plugin => ({
  name: 'market-api',
  configureServer(server) {
    void startCallbackServer(schwab).then((srv) => server.httpServer?.once('close', () => srv?.close()))
    server.middlewares.use('/api', async (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const query = Object.fromEntries(url.searchParams)
      // live prices pushed from OpenD (Moomoo only); without Moomoo the browser keeps polling
      const useMoomoo = !!moomoo && (sources.get().moomoo || !schwab.connected)
      const useSchwab = schwab.connected && (sources.get().schwab || !moomoo)
      if (url.pathname === '/stream') {
        if (!moomoo || !useMoomoo) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: 'Unknown endpoint: /stream' }))
          return
        }
        await handleStream(moomoo.client, req, res, query)
        return
      }
      // local-only: the Schwab setup screen (app key, login); the secret never leaves this computer
      if (url.pathname.startsWith('/schwab/')) {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const r = await handleSchwabAdmin(schwab, url.pathname.slice(8), req.method ?? 'GET', Buffer.concat(chunks).toString('utf8'), req.headers, req.socket.remoteAddress)
        res.statusCode = r.status
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(r.body))
        return
      }
      // local-only: which data APIs are used (Moomoo, Schwab or both)
      if (url.pathname === '/sources') {
        const chunks: Buffer[] = []
        for await (const c of req) chunks.push(c as Buffer)
        const r = handleSourcesAdmin(sources, { moomooConfigured: !!moomoo, moomooConnected: () => !!moomoo?.client.connected, schwabConnected: () => schwab.connected, schwabConfigured: () => schwab.configured }, req.method ?? 'GET', Buffer.concat(chunks).toString('utf8'), req.headers, req.socket.remoteAddress)
        res.statusCode = r.status
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(r.body))
        return
      }
      // local-only: politicians' trades (Alpha Vantage key and disk cache stay on this computer)
      if (url.pathname === '/politicians' || url.pathname === '/politicians/list') {
        const r = await politicians(url.pathname, query)
        res.statusCode = r.status
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(r.body))
        return
      }
      const { route } = await server.ssrLoadModule('/api/_lib/market.ts')
      // index prices, candles and option chains come from Schwab when it is connected (Moomoo / Yahoo handle the rest)
      // the choice made in the Data menu: Moomoo only, Schwab only, or both (a source that is not set up is skipped)
      const handler = useMoomoo && useSchwab ? withSchwab(withMoomoo(route, moomoo!.client, moomoo!.cfg), schwab)
        : useSchwab ? withSchwabOnly(schwab)
        : useMoomoo ? withMoomoo(route, moomoo!.client, moomoo!.cfg)
        : route
      const result = await handler(url.pathname, query)
      res.statusCode = result.status
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(result.body))
    })
  }
})

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  let moomoo: { client: MoomooQuoteClient; cfg: MoomooConfig } | null = null
  if (env.MOOMOO_ENABLED === 'true') {
    const cfg: MoomooConfig = {
      host: env.MOOMOO_HOST || '127.0.0.1',
      protocol: env.MOOMOO_PROTOCOL === 'ws' ? 'ws' : 'tcp',
      // OpenD's API port is 11111; its separate WebSocket port (default 33333) is only for MOOMOO_PROTOCOL=ws
      port: Number(env.MOOMOO_PORT) || (env.MOOMOO_PROTOCOL === 'ws' ? 33333 : 11111),
      key: env.MOOMOO_KEY || undefined,
      ssl: env.MOOMOO_SSL === 'true',
      // quotes only from Moomoo (no delayed Yahoo prices) unless MOOMOO_ONLY=false
      only: env.MOOMOO_ONLY !== 'false',
    }
    moomoo = { client: new MoomooQuoteClient(cfg), cfg }
    console.log(`[moomoo] live data from OpenD at ${cfg.host}:${cfg.port} via ${cfg.protocol} (read-only${cfg.only ? ', Moomoo only' : ', Yahoo fallback'})`)
  }
  return {
    // MY_PUBLIC_IP (optional, comma separated, in .env.local) marks your own address when you open the tunnel link yourself
    plugins: [visitorLog({ myIps: (env.MY_PUBLIC_IP || '').split(',') }), react(), marketApi(moomoo, createPoliticiansRoute(env.ALPHAVANTAGE_API_KEY || undefined, '.cache'), new SchwabClient(), new SourceSettings())],
    server: {
      port: 3000,
      open: true
    }
  }
})
