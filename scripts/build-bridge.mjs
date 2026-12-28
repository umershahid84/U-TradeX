// Builds the data bridge (local/bridge.ts) into one file the site offers for download: dist/bridge/.
// Runs after `vite build`. The bridge only answers the site(s) named here.
import { build } from 'esbuild'
import crypto from 'node:crypto'
import fs from 'node:fs'

const env = process.env
const https = (h) => (h ? [`https://${h}`] : [])
const origins = [...new Set([
  ...(env.SITE_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => new URL(s).origin),
  ...(env.VERCEL_ENV && env.VERCEL_ENV !== 'production' ? [...https(env.VERCEL_BRANCH_URL), ...https(env.VERCEL_URL)] : []),
  ...https(env.VERCEL_PROJECT_PRODUCTION_URL),
])]
if (!origins.length) origins.push('http://localhost:4173') // `npm run preview`

const bundle = async (version) => (await build({
  entryPoints: ['local/bridge.ts'], bundle: true, platform: 'node', target: 'node20', format: 'cjs', write: false, minify: false, logLevel: 'error',
  define: { __SITE_ORIGINS__: JSON.stringify(origins), __BRIDGE_VERSION__: JSON.stringify(version) },
})).outputFiles[0].text

const version = crypto.createHash('sha256').update(await bundle('x')).digest('hex').slice(0, 10)
const name = `u-tradex-bridge-${version}.cjs`
const url = `${origins[0]}/bridge/${name}`
fs.rmSync('dist/bridge', { recursive: true, force: true })
fs.mkdirSync('dist/bridge', { recursive: true })
fs.writeFileSync(`dist/bridge/${name}`, await bundle(version))
fs.writeFileSync('dist/bridge/version.json', JSON.stringify({ version, file: name }))
const starter = (run) => `@echo off
title U-TradeX data bridge
set "DIR=%USERPROFILE%\\.u-tradex"
set "APP=%DIR%\\${name}"
where node >nul 2>nul
if errorlevel 1 (
  echo The data bridge needs Node.js ^(free^). Its download page opens now: install the LTS version, then start this file again.
  start "" https://nodejs.org/en/download
  pause
  exit /b 1
)
if not exist "%DIR%" mkdir "%DIR%"
if not exist "%APP%" (
  echo Downloading the data bridge...
  curl -fsSL -o "%APP%.part" "${url}"
  if errorlevel 1 (
    echo The download did not work. Check your internet connection and try again.
    pause
    exit /b 1
  )
  move /y "%APP%.part" "%APP%" >nul
)
${run}
`.replace(/\n/g, '\r\n')
fs.writeFileSync('dist/bridge/U-TradeX-bridge.bat', starter('node "%APP%"\necho.\necho The data bridge has stopped.\npause'))
// the same program without a window, started at sign-in
fs.writeFileSync('dist/bridge/U-TradeX-bridge-background.bat', starter('node "%APP%" --manage\nif errorlevel 1 pause'))
console.log(`bridge ${version} for ${origins.join(', ')}`)
