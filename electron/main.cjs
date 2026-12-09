// U-TradeX desktop launcher: starts the platform's local server (the same one `npm run dev` runs) and shows it in its own
// window. Double-click U-TradeX.exe, no terminal. Closing the window stops the server.
//
// The server is the project's Vite dev server (it also serves /api and the optional Moomoo OpenD connection), run with
// Electron's built-in Node, so Node.js does not have to be installed. The project folder (with node_modules) must be
// next to the .exe or one of its parents.
const { app, BrowserWindow, dialog, Menu, shell } = require('electron');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
let server = null;
let win = null;

const isProject = (dir) => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg.name === 'u-tradex' && fs.existsSync(path.join(dir, 'vite.config.ts'));
  } catch {
    return false;
  }
};

// the project folder: remembered choice, else walk up from the .exe (portable builds report their real folder), else ask
const settingsFile = () => path.join(app.getPath('userData'), 'project-folder.txt');
const findProject = () => {
  const starts = [process.env.PORTABLE_EXECUTABLE_DIR, path.dirname(process.execPath), process.cwd(), path.join(__dirname, '..')].filter(Boolean);
  for (const s of starts) {
    let dir = path.resolve(s);
    for (let i = 0; i < 6; i++) {
      if (isProject(dir)) return dir;
      const up = path.dirname(dir);
      if (up === dir) break;
      dir = up;
    }
  }
  try {
    const saved = fs.readFileSync(settingsFile(), 'utf8').trim();
    if (saved && isProject(saved)) return saved;
  } catch {
    /* nothing saved yet */
  }
  return null;
};
const askProject = async () => {
  const r = await dialog.showOpenDialog({ title: 'Choose the U-TradeX project folder (the one with package.json and node_modules)', properties: ['openDirectory'] });
  const dir = r.filePaths[0];
  if (!dir || !isProject(dir)) return null;
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), dir);
  return dir;
};

const ping = () =>
  new Promise((resolve) => {
    const req = http.get(URL, (res) => { res.resume(); resolve(res.statusCode > 0); });
    req.on('error', () => resolve(false));
    req.setTimeout(1500, () => { req.destroy(); resolve(false); });
  });

const waitForServer = async (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ping()) return true;
    if (server && server.exitCode !== null) return false;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
};

const startServer = (root) => {
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(vite)) throw new Error('node_modules is missing. Open a terminal in the project folder and run "npm install" once.');
  server = spawn(process.execPath, [vite, '--port', String(PORT), '--strictPort'], {
    cwd: root,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', BROWSER: 'none' },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  const keep = (d) => { log = (log + d.toString()).slice(-4000); };
  server.stdout.on('data', keep);
  server.stderr.on('data', keep);
  server.getLog = () => log;
};

const stopServer = () => {
  if (!server || server.exitCode !== null) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    else server.kill('SIGTERM');
  } catch {
    /* already gone */
  }
};

const openWindow = () => {
  win = new BrowserWindow({
    width: 1920,
    height: 1080,
    show: false,
    backgroundColor: '#0a0e27',
    title: 'U-TradeX',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  Menu.setApplicationMenu(null);
  win.maximize();
  win.loadURL(URL);
  win.once('ready-to-show', () => win.show());
  // used by the build check only: take a picture of the loaded platform and quit
  if (process.env.UTRADEX_SELFTEST) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      try { fs.writeFileSync(process.env.UTRADEX_SELFTEST, (await win.webContents.capturePage()).toPNG()); } catch { /* ignore */ }
      app.quit();
    }, 9000));
  }
  // links to other sites open in the normal browser, not inside the platform window
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
};

const splash = () => {
  const s = new BrowserWindow({ width: 420, height: 220, frame: false, resizable: false, alwaysOnTop: true, backgroundColor: '#0a0e27' });
  s.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(
    '<body style="margin:0;background:#0a0e27;color:#e0e0e0;font-family:Segoe UI,Arial,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh">' +
    '<div style="font-size:34px;font-weight:700"><span style="color:#26a69a">U-Trade</span><span style="color:#ffb74d">X</span></div>' +
    '<div style="margin-top:14px;font-size:13px;color:#8a8fb5">Starting the platform…</div></body>'));
  return s;
};

// one copy at a time: a second double-click just brings the first to the front
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    const sp = splash();
    try {
      let root = null;
      // the platform may already be running (npm run dev): then just open it
      if (!(await ping())) {
        root = findProject() || (await askProject());
        if (!root) throw new Error('The U-TradeX project folder was not found. Put U-TradeX.exe inside the project folder (or the "release" folder in it), or choose the folder when asked.');
        startServer(root);
        if (!(await waitForServer(60000))) throw new Error('The platform did not start in time.\n\n' + (server && server.getLog ? server.getLog() : ''));
      }
      openWindow();
      sp.close();
    } catch (e) {
      sp.close();
      dialog.showErrorBox('U-TradeX could not start', e instanceof Error ? e.message : String(e));
      app.quit();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', stopServer);
  process.on('exit', stopServer);
}
