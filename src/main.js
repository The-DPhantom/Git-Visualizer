'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { createAssistant } = require('./assistant');

const FIELD = '\x1f';
const RECORD = '\x1e';

// ---------- Einstellungen (Repo-Liste) ----------
function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
  } catch {
    return { repos: [], lastRepo: null };
  }
}

function saveSettings(s) {
  fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2), 'utf8');
}

// ---------- Git-Helfer ----------
function git(cwd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      ['-c', 'core.quotepath=off', '-c', 'log.showSignature=false', ...args],
      { cwd, maxBuffer: 256 * 1024 * 1024, windowsHide: true, timeout: opts.timeout || 60000 },
      (err, stdout, stderr) => {
        if (err) {
          err.message = (stderr || err.message || '').trim();
          return reject(err);
        }
        resolve(stdout);
      }
    );
  });
}

async function repoRoot(dir) {
  const out = await git(dir, ['rev-parse', '--show-toplevel']);
  return path.normalize(out.trim());
}

function isRepoDir(dir) {
  try {
    return fs.existsSync(path.join(dir, '.git'));
  } catch {
    return false;
  }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'AppData', '$Recycle.Bin', 'build', 'dist', '.gradle', '.idea', 'vendor', 'target', 'bin', 'obj']);

function findRepos(base, maxDepth = 4) {
  const found = [];
  const walk = (dir, depth) => {
    if (isRepoDir(dir)) {
      found.push(path.normalize(dir));
      return; // keine verschachtelten Repos weiter durchsuchen
    }
    if (depth >= maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(base, 0);
  return found;
}

// ---------- Fenster ----------
let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0f1117',
    title: 'Git Branch Viewer',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('focus', () => win.webContents.send('window-focus'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => assistant.disposeAll());

// ---------- KI-Assistent ----------
const assistant = createAssistant((event) => {
  if (win && !win.isDestroyed()) win.webContents.send('assistant:event', event);
});

ipcMain.handle('assistant:prompt', (_e, repo, text) => assistant.prompt(repo, String(text)));
ipcMain.handle('assistant:respond', (_e, repo, requestId, answer) => assistant.respond(repo, requestId, answer || {}));
ipcMain.handle('assistant:stop', (_e, repo) => assistant.stop(repo));
ipcMain.handle('assistant:reset', (_e, repo) => assistant.reset(repo));
ipcMain.handle('assistant:autoApprove', (_e, repo, on) => assistant.setAutoApprove(repo, on));
ipcMain.handle('assistant:authStatus', () => assistant.authStatus());
ipcMain.handle('assistant:login', (_e, mode) => assistant.login(mode === 'console' ? 'console' : 'claudeai'));
ipcMain.handle('assistant:loginCode', (_e, code) => assistant.loginCode(String(code || '')));
ipcMain.handle('assistant:loginCancel', () => assistant.loginCancel());
ipcMain.handle('assistant:logout', () => assistant.logout());
ipcMain.handle('assistant:explain',(_e, repo, tool, input) => assistant.explain(repo, String(tool), input || {}));

// ---------- IPC ----------
// Pfade aus der Kommandozeile (z.B. "Git Branch Viewer.exe C:\code\projekt") übernehmen
let argvHandled = false;
async function addReposFromArgv() {
  if (argvHandled) return;
  argvHandled = true;
  const args = process.argv.slice(app.isPackaged ? 1 : 2).filter((a) => !a.startsWith('-') && a !== '.');
  const s = loadSettings();
  for (const a of args) {
    try {
      if (!fs.statSync(a).isDirectory()) continue;
      const root = await repoRoot(a);
      if (!s.repos.includes(root)) s.repos.push(root);
      s.lastRepo = root;
    } catch {
      /* kein Repo – ignorieren */
    }
  }
  if (args.length) saveSettings(s);
}

ipcMain.handle('settings:get', async () => {
  await addReposFromArgv();
  return loadSettings();
});

ipcMain.handle('settings:setLastRepo', (_e, repo) => {
  const s = loadSettings();
  s.lastRepo = repo;
  saveSettings(s);
});

ipcMain.handle('repos:add', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Git-Repository auswählen',
    properties: ['openDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return { added: [] };
  const dir = res.filePaths[0];
  let root;
  try {
    root = await repoRoot(dir);
  } catch {
    return { added: [], error: 'Der gewählte Ordner ist kein Git-Repository.' };
  }
  const s = loadSettings();
  if (!s.repos.includes(root)) s.repos.push(root);
  saveSettings(s);
  return { added: [root], repos: s.repos };
});

ipcMain.handle('repos:scan', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Ordner nach Git-Repositories durchsuchen',
    properties: ['openDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return { added: [] };
  const found = findRepos(res.filePaths[0]);
  const s = loadSettings();
  const added = found.filter((r) => !s.repos.includes(r));
  s.repos.push(...added);
  saveSettings(s);
  return { added, found: found.length, repos: s.repos };
});

ipcMain.handle('repos:remove', (_e, repo) => {
  const s = loadSettings();
  s.repos = s.repos.filter((r) => r !== repo);
  if (s.lastRepo === repo) s.lastRepo = null;
  saveSettings(s);
  return s.repos;
});

ipcMain.handle('repo:open-folder', (_e, repo) => shell.openPath(repo));

ipcMain.handle('repo:graph', async (_e, repo, opts = {}) => {
  const limit = Math.max(50, Math.min(Number(opts.limit) || 1000, 20000));
  const args = [
    'log',
    '--date-order',
    `-n${limit}`,
    `--format=${['%H', '%P', '%an', '%ae', '%at', '%D', '%s'].join('%x1f')}%x1e`,
  ];
  // Stashes erzeugen viele Seiten-Commits, die selten interessieren
  // (--exclude muss vor --all/--branches stehen)
  args.push('--exclude=refs/stash');
  if (opts.remotes === false) {
    args.push('--branches', '--tags', 'HEAD');
  } else {
    args.push('--all');
  }

  let raw;
  try {
    raw = await git(repo, args);
  } catch (err) {
    if (/does not have any commits|unknown revision|bad default revision/i.test(err.message)) {
      raw = '';
    } else {
      throw err;
    }
  }

  const remoteNames = (await git(repo, ['remote']).catch(() => ''))
    .split('\n').map((r) => r.trim()).filter(Boolean);

  const commits = raw
    .split(RECORD)
    .map((r) => r.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((r) => {
      const [hash, parents, author, email, time, refs, subject] = r.split(FIELD);
      return {
        hash,
        parents: parents ? parents.split(' ').filter(Boolean) : [],
        author,
        email,
        time: Number(time) * 1000,
        refs: parseRefs(refs || '', remoteNames),
        subject: subject || '',
      };
    });

  const [branches, head, status] = await Promise.all([
    readBranches(repo),
    git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).then((s) => s.trim()).catch(() => ''),
    git(repo, ['status', '--porcelain']).then((s) => s.split('\n').filter(Boolean).length).catch(() => 0),
  ]);

  return { repo, name: path.basename(repo), commits, branches, head, dirty: status, limit, truncated: commits.length >= limit };
});

ipcMain.handle('repo:commit', async (_e, repo, hash) => {
  if (!/^[0-9a-f]{7,64}$/i.test(hash)) throw new Error('Ungültiger Commit');
  const [body, stat, contains] = await Promise.all([
    git(repo, ['show', '-s', '--format=%B', hash]),
    git(repo, ['show', '--format=', '--stat=120', '--stat-graph-width=20', hash]).catch(() => ''),
    git(repo, ['branch', '-a', '--contains', hash, '--format=%(refname:short)']).catch(() => ''),
  ]);
  return {
    body: body.trim(),
    stat: stat.trim(),
    containedIn: contains.split('\n').map((s) => s.trim()).filter(Boolean),
  };
});

ipcMain.handle('repo:fetch', async (_e, repo) => {
  await git(repo, ['fetch', '--all', '--prune'], { timeout: 180000 });
  return true;
});

function parseRefs(d, remoteNames = []) {
  const isRemote = (name) => remoteNames.some((r) => name.startsWith(r + '/'));
  const refs = [];
  for (let part of d.split(', ').map((s) => s.trim()).filter(Boolean)) {
    if (part.startsWith('HEAD -> ')) {
      refs.push({ type: 'head' });
      part = part.slice(8);
      refs.push({ type: 'local', name: part, current: true });
    } else if (part === 'HEAD') {
      refs.push({ type: 'head', detached: true });
    } else if (part.startsWith('tag: ')) {
      refs.push({ type: 'tag', name: part.slice(5) });
    } else if (part.endsWith('/HEAD')) {
      // origin/HEAD überspringen – Rauschen
    } else if (isRemote(part)) {
      refs.push({ type: 'remote', name: part });
    } else {
      refs.push({ type: 'local', name: part });
    }
  }
  return refs;
}

async function readBranches(repo) {
  const fmt = ['%(refname)', '%(refname:short)', '%(objectname)', '%(upstream:short)', '%(upstream:track)', '%(committerdate:unix)'].join('%09');
  const out = await git(repo, ['for-each-ref', `--format=${fmt}`, 'refs/heads', 'refs/remotes']).catch(() => '');
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [ref, name, hash, upstream, track, date] = line.split('\t');
      const ahead = /ahead (\d+)/.exec(track || '');
      const behind = /behind (\d+)/.exec(track || '');
      return {
        name,
        hash,
        remote: ref.startsWith('refs/remotes/'),
        upstream: upstream || null,
        gone: /gone/.test(track || ''),
        ahead: ahead ? Number(ahead[1]) : 0,
        behind: behind ? Number(behind[1]) : 0,
        date: Number(date) * 1000,
      };
    })
    .filter((b) => !b.name.endsWith('/HEAD') && b.name !== 'HEAD');
}
