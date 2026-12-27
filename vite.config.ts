import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { MoomooQuoteClient, type MoomooConfig } from './local/moomoo'
import { createPoliticiansRoute } from './local/politicians'
import { createLocalApi } from './local/apiRouter'
import { visitorLog } from './local/visitors'
import { SourceSettings } from './local/sources'
import { SchwabClient, startCallbackServer } from './local/schwab'

// Serves /api/* locally with the same handlers Vercel runs in production (api/_lib/market.ts).
// With MOOMOO_ENABLED=true in .env.local, live quotes come from your Moomoo account through the OpenD
// gateway on this computer (read-only; see local/moomoo.ts) and Yahoo covers everything else.
const marketApi = (moomoo: { client: MoomooQuoteClient; cfg: MoomooConfig } | null, politicians: ReturnType<typeof createPoliticiansRoute>, schwab: SchwabClient, sources: SourceSettings): Plugin => ({
  name: 'market-api',
  configureServer(server) {
    void startCallbackServer(schwab).then((srv) => server.httpServer?.once('close', () => srv?.close()))
    const api = createLocalApi({ moomoo: () => moomoo, politicians, schwab, sources, base: async (p, q) => (await server.ssrLoadModule('/api/_lib/market.ts')).route(p, q) })
    server.middlewares.use('/api', (req, res) => void api(req, res))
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
