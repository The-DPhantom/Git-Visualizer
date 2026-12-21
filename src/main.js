'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { createAssistant } = require('./assistant');
const { collectChanges, descriptionPrompt } = require('./prdescription');

const FIELD = '\x1f';
const RECORD = '\x1e';

// ---------- Einstellungen (Repo-Liste) ----------
function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

// Jedes Mal neue Objekte, damit Standardwerte nie zwischen Aufrufen geteilt werden
const defaultSettings = () => ({ repos: [], lastRepo: null, language: 'de', branchColors: {}, hiddenBranches: {}, shownDeleted: {}, prWatch: {}, deletedLog: {} });

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return err.code === 'ENOENT' ? null : undefined; // null = fehlt, undefined = unlesbar
  }
}

function loadSettings() {
  let s = readJson(settingsFile());
  // Unlesbare/fehlende Datei: auf die letzte gute Sicherung zurückgreifen statt alles zu verlieren
  if (!s || typeof s !== 'object') s = readJson(settingsFile() + '.bak') || {};
  s = { ...defaultSettings(), ...s };
  if (!Array.isArray(s.repos)) s.repos = [];
  if (!['de', 'en'].includes(s.language)) s.language = 'de';
  if (!s.branchColors || typeof s.branchColors !== 'object') s.branchColors = {};
  if (!s.hiddenBranches || typeof s.hiddenBranches !== 'object') s.hiddenBranches = {};
  if (!s.shownDeleted || typeof s.shownDeleted !== 'object') s.shownDeleted = {};
  if (!s.prWatch || typeof s.prWatch !== 'object') s.prWatch = {};
  if (!s.deletedLog || typeof s.deletedLog !== 'object') s.deletedLog = {};
  return s;
}

function saveSettings(s) {
  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Atomar schreiben (erst Temp-Datei, dann umbenennen) und die bisherige Fassung sichern,
  // damit ein Abbruch mitten im Schreiben die Repo-Liste nicht leert.
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), 'utf8');
  if (readJson(file)) fs.copyFileSync(file, file + '.bak');
  fs.renameSync(tmp, file);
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
}, { getLanguage: () => loadSettings().language });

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

// Sprache der KI-Antworten
ipcMain.handle('settings:setLanguage', (_e, lang) => {
  const s = loadSettings();
  s.language = lang === 'en' ? 'en' : 'de';
  saveSettings(s);
  return s.language;
});

// Eigene Branch-Farben je Repository (Schlüssel: Branchname ohne Remote-Präfix)
ipcMain.handle('settings:setBranchColor', (_e, repo, name, color) => {
  const s = loadSettings();
  const map = { ...(s.branchColors[repo] || {}) };
  if (name == null) {
    delete s.branchColors[repo];
  } else {
    if (color && /^#[0-9a-f]{6}$/i.test(color)) map[String(name)] = color.toLowerCase();
    else delete map[String(name)];
    s.branchColors[repo] = map;
  }
  saveSettings(s);
  return s.branchColors[repo] || {};
});

// Ausgeblendete Branches je Repository (Schlüssel: Branchname ohne Remote-Präfix)
ipcMain.handle('settings:setBranchHidden', (_e, repo, name, hidden) => {
  const s = loadSettings();
  const set = new Set(s.hiddenBranches[repo] || []);
  if (name == null) set.clear();
  else if (hidden) set.add(String(name));
  else set.delete(String(name));
  if (set.size) s.hiddenBranches[repo] = [...set].sort();
  else delete s.hiddenBranches[repo];
  saveSettings(s);
  return s.hiddenBranches[repo] || [];
});

// Gelöschte Branches (aus Merge-Nachrichten) sind standardmäßig ausgeblendet; hier die eingeblendeten
ipcMain.handle('settings:setDeletedShown', (_e, repo, name, shown) => {
  const s = loadSettings();
  const set = new Set(s.shownDeleted[repo] || []);
  if (name == null) set.clear();
  else if (shown) set.add(String(name));
  else set.delete(String(name));
  if (set.size) s.shownDeleted[repo] = [...set].sort();
  else delete s.shownDeleted[repo];
  saveSettings(s);
  return s.shownDeleted[repo] || [];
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
    `--format=${['%H', '%P', '%T', '%an', '%ae', '%at', '%D', '%s'].join('%x1f')}%x1e`,
  ];
  // Stashes erzeugen viele Seiten-Commits, die selten interessieren
  // (--exclude muss vor --all/--branches stehen)
  args.push('--exclude=refs/stash');
  // Ausgeblendete Branches (lokal und auf allen Remotes) nicht durchlaufen
  const hiddenKeys = loadSettings().hiddenBranches[repo] || [];
  const remoteList = await remotesOf(repo);
  for (const k of hiddenKeys) {
    args.push(`--exclude=refs/heads/${k}`);
    for (const r of remoteList) args.push(`--exclude=refs/remotes/${r}/${k}`);
  }
  if (opts.remotes === false) {
    args.push('--branches', '--tags', 'HEAD');
  } else {
    args.push('--all');
  }
  // Über die App gelöschte Branches: ihren letzten Stand mitlesen, solange git ihn noch hat
  const deletedLog = [];
  for (const d of loadSettings().deletedLog[repo] || []) {
    const ok = await git(repo, ['cat-file', '-e', `${d.hash}^{commit}`]).then(() => true, () => false);
    if (!ok) continue;
    deletedLog.push(d);
    args.push(d.hash);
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
      const [hash, parents, tree, author, email, time, refs, subject] = r.split(FIELD);
      return {
        hash,
        parents: parents ? parents.split(' ').filter(Boolean) : [],
        tree,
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

  // Ausgeblendete Branches markieren und ihre Labels aus dem Graphen nehmen
  const hiddenSet = new Set(hiddenKeys);
  const keyOf = (name, remote) => {
    if (!remote) return name;
    const r = remoteList.find((x) => name.startsWith(x + '/'));
    return r ? name.slice(r.length + 1) : name;
  };
  if (hiddenSet.size) {
    for (const b of branches) b.hidden = hiddenSet.has(keyOf(b.name, b.remote));
    for (const c of commits) {
      c.refs = c.refs.filter((r) => !((r.type === 'local' || r.type === 'remote') && hiddenSet.has(keyOf(r.name, r.type === 'remote'))));
    }
  }

  return { repo, name: path.basename(repo), commits, branches, head, dirty: status, limit, truncated: commits.length >= limit, hiddenKeys, deletedLog };
});

// Änderungen eines Commits gegenüber seinem ersten Elternteil (bei Merges: was neu ins Ziel kam)
const COMMIT_DIFF = ['log', '-1', '--format=', '-m', '--first-parent', '--root', '-M', '--no-color', '--no-ext-diff'];

/** Dateiliste: numstat liefert +/-, name-status den Änderungstyp (beide mit -z). */
function parseFiles(numstat, nameStatus) {
  const files = [];
  const ns = numstat.replace(/^[\0\n]+/, '').split('\0');
  for (let i = 0; i < ns.length; i++) {
    if (!ns[i]) continue;
    const [add, del, p] = ns[i].split('\t');
    let path = p, from = null;
    if (p === '') { from = ns[++i]; path = ns[++i]; } // Umbenennung: alt, neu folgen
    files.push({ path, from, add: add === '-' ? null : Number(add), del: del === '-' ? null : Number(del), status: 'M' });
  }
  const st = nameStatus.replace(/^[\0\n]+/, '').split('\0');
  const statusByPath = new Map();
  for (let i = 0; i < st.length; i++) {
    const code = st[i];
    if (!code) continue;
    if (/^[RC]/.test(code)) { i += 2; statusByPath.set(st[i], code[0]); } else { i += 1; statusByPath.set(st[i], code[0]); }
  }
  for (const f of files) f.status = statusByPath.get(f.path) || f.status;
  return files;
}

ipcMain.handle('repo:commitDiff', async (_e, repo, hash, file, from) => {
  if (!/^[0-9a-f]{7,64}$/i.test(hash)) throw new Error('Ungültiger Commit');
  const paths = [from, file].filter(Boolean).map(String);
  const patch = await git(repo, ['--literal-pathspecs', ...COMMIT_DIFF, '-p', hash, '--', ...paths]);
  return patch.slice(0, PATCH_LIMIT);
});

ipcMain.handle('repo:commit', async (_e, repo, hash) => {
  if (!/^[0-9a-f]{7,64}$/i.test(hash)) throw new Error('Ungültiger Commit');
  const [body, numstat, nameStatus, contains, remotes] = await Promise.all([
    git(repo, ['show', '-s', '--format=%B', hash]),
    git(repo, [...COMMIT_DIFF, '--numstat', '-z', hash]),
    git(repo, [...COMMIT_DIFF, '--name-status', '-z', hash]),
    git(repo, ['branch', '-a', '--contains', hash, '--format=%(refname:short)']).catch(() => ''),
    remotesOf(repo),
  ]);
  return {
    body: body.trim(),
    files: parseFiles(numstat, nameStatus),
    // "origin/HEAD" (bzw. nur "origin") ist ein Verweis, kein eigener Branch
    containedIn: contains.split('\n').map((s) => s.trim())
      .filter((s) => s && !s.startsWith('(') && !s.endsWith('/HEAD') && !remotes.includes(s)),
  };
});

/** Prüft eine vom Renderer gelieferte Revision (Hash oder Branchname) und liefert den Commit-Hash. */
async function resolveRev(repo, rev) {
  rev = String(rev || '');
  if (!rev || rev.startsWith('-') || /[\s~^:?*[\\]|\.\.|@\{/.test(rev)) throw new Error(`Ungültige Revision: ${rev}`);
  const out = await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]).catch(() => '');
  const hash = out.trim();
  if (!/^[0-9a-f]{40,64}$/.test(hash)) throw new Error(`Revision nicht gefunden: ${rev}`);
  return hash;
}

const COMPARE_LIMIT = 2000;
const PATCH_LIMIT = 6 * 1024 * 1024;

/**
 * Vergleicht zwei Stände A und B:
 * - Commits nur in A / nur in B (mit Merge-Basis als Grenze) für den Mini-Graphen
 * - "leere" Commits: Dateistand gleich dem eines Elternteils, bringen also nichts Neues
 * - Dateiunterschiede und vollständiger Diff von B nach A (grün = steht so in A)
 */
ipcMain.handle('repo:compare', async (_e, repo, a, b) => {
  const [ha, hb] = await Promise.all([resolveRev(repo, a), resolveRev(repo, b)]);
  const fmt = ['%m', '%H', '%P', '%T', '%an', '%at', '%D', '%s'].join('%x1f') + '%x1e';
  const [rawLog, bases, numstat, nameStatus, patch] = await Promise.all([
    git(repo, ['log', '--left-right', '--boundary', '--date-order', `-n${COMPARE_LIMIT}`, `--format=${fmt}`, `${ha}...${hb}`]),
    git(repo, ['merge-base', '--all', ha, hb]).catch(() => ''),
    git(repo, ['diff', '--numstat', '-z', '-M', hb, ha]),
    git(repo, ['diff', '--name-status', '-z', '-M', hb, ha]),
    git(repo, ['diff', '-M', '--no-color', '--no-ext-diff', hb, ha]).catch(() => ''),
  ]);
  const remoteNames = (await git(repo, ['remote']).catch(() => '')).split('\n').map((r) => r.trim()).filter(Boolean);

  const commits = rawLog.split(RECORD).map((r) => r.replace(/^\s+/, '')).filter(Boolean).map((r) => {
    const [mark, hash, parents, tree, author, time, refs, subject] = r.split(FIELD);
    return {
      side: mark === '<' ? 'a' : mark === '>' ? 'b' : 'base',
      hash, tree, author, subject: subject || '',
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      time: Number(time) * 1000,
      refs: parseRefs(refs || '', remoteNames),
    };
  });

  // Dateistände der Eltern, die nicht in der Liste stehen, für die Leer-Erkennung nachladen
  const treeOf = new Map(commits.map((c) => [c.hash, c.tree]));
  const missing = [...new Set(commits.filter((c) => c.side !== 'base').flatMap((c) => c.parents).filter((p) => !treeOf.has(p)))];
  if (missing.length) {
    const out = await git(repo, ['log', '--no-walk=unsorted', '--format=%H %T', ...missing]).catch(() => '');
    for (const line of out.split('\n')) {
      const [h, t] = line.trim().split(' ');
      if (h && t) treeOf.set(h, t);
    }
  }
  for (const c of commits) {
    if (c.side === 'base') continue;
    const same = c.parents.find((p) => treeOf.get(p) === c.tree);
    if (same) c.emptyLike = same; // gleicher Dateistand wie dieser Elternteil
  }

  return {
    a: ha, b: hb,
    mergeBases: bases.split('\n').map((s) => s.trim()).filter(Boolean),
    commits,
    truncated: commits.filter((c) => c.side !== 'base').length >= COMPARE_LIMIT,
    files: parseFiles(numstat, nameStatus),
    patch: patch.length > PATCH_LIMIT ? patch.slice(0, PATCH_LIMIT) : patch,
    patchTruncated: patch.length > PATCH_LIMIT,
  };
});

ipcMain.handle('repo:fetch', async (_e, repo) => {
  await git(repo, ['fetch', '--all', '--prune'], { timeout: 180000 });
  return true;
});

// ---------- Branches anlegen / löschen, Pull Requests ----------
async function remotesOf(repo) {
  return (await git(repo, ['remote']).catch(() => '')).split('\n').map((r) => r.trim()).filter(Boolean);
}

/** Zerlegt "origin/feature/x" in { remote: 'origin', branch: 'feature/x' }. */
async function splitRemoteBranch(repo, name) {
  const remotes = await remotesOf(repo);
  const remote = remotes.sort((a, b) => b.length - a.length).find((r) => name.startsWith(r + '/'));
  return remote ? { remote, branch: name.slice(remote.length + 1) } : null;
}

async function checkBranchName(repo, name) {
  name = String(name || '').trim();
  if (!name || name.startsWith('-')) throw new Error('Ungültiger Branchname.');
  await git(repo, ['check-ref-format', '--branch', name]).catch(() => {
    throw new Error(`„${name}“ ist kein gültiger Branchname (keine Leerzeichen, kein „..“, „~“, „^“, „:“ usw.).`);
  });
  return name;
}

ipcMain.handle('branch:create', async (_e, repo, { name, start, checkout, push } = {}) => {
  name = await checkBranchName(repo, name);
  const startHash = await resolveRev(repo, start || 'HEAD');
  const exists = await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${name}`]).then(() => true, () => false);
  if (exists) throw new Error(`Der Branch „${name}“ existiert bereits.`);
  await git(repo, ['branch', name, startHash]);
  const done = { name, checkedOut: false, pushed: false };
  if (checkout) {
    await git(repo, ['checkout', name]).catch((err) => {
      throw new Error(`Branch „${name}“ wurde angelegt, aber nicht ausgecheckt: ${err.message}`);
    });
    done.checkedOut = true;
  }
  if (push) {
    const remote = (await remotesOf(repo)).includes('origin') ? 'origin' : (await remotesOf(repo))[0];
    if (!remote) throw new Error(`Branch „${name}“ wurde angelegt, aber es gibt kein Remote zum Pushen.`);
    await git(repo, ['push', '-u', remote, name], { timeout: 180000 }).catch((err) => {
      throw new Error(`Branch „${name}“ wurde angelegt, aber Push fehlgeschlagen: ${err.message}`);
    });
    done.pushed = true;
  }
  return done;
});

/** Gelöschten Branch merken (Name ohne Remote, letzter Stand), damit er unter „Gelöscht“ bleibt. */
function logDeleted(repo, { name, hash, remote }) {
  if (!name || !/^[0-9a-f]{40}$/.test(hash || '')) return;
  const s = loadSettings();
  const list = (s.deletedLog[repo] || []).filter((d) => !(d.name === name && d.remote === (remote || null)));
  list.push({ name, hash, remote: remote || null, at: Date.now() });
  s.deletedLog[repo] = list.slice(-200);
  saveSettings(s);
}

const refHash = (repo, ref) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).then((h) => h.trim(), () => '');

/** Gelöschten Branch am gemerkten Stand wiederherstellen (lokal oder auf dem Remote). */
ipcMain.handle('branch:restore', async (_e, repo, { name, hash, remote } = {}) => {
  name = String(name || '');
  if (!name || name.startsWith('-') || !/^[0-9a-f]{40}$/.test(hash || '')) throw new Error('Ungültige Angaben.');
  await checkBranchName(repo, name);
  if (remote) {
    if (!(await remotesOf(repo)).includes(remote)) throw new Error(`Remote „${remote}“ gibt es nicht.`);
    await git(repo, ['push', remote, `${hash}:refs/heads/${name}`], { timeout: 180000 });
    await git(repo, ['fetch', remote, name], { timeout: 180000 }).catch(() => {});
  } else {
    await git(repo, ['branch', name, hash]);
  }
  const s = loadSettings();
  s.deletedLog[repo] = (s.deletedLog[repo] || []).filter((d) => !(d.name === name && d.remote === (remote || null)));
  if (!s.deletedLog[repo].length) delete s.deletedLog[repo];
  saveSettings(s);
  return true;
});

/** Gemerkten gelöschten Branch endgültig vergessen. */
ipcMain.handle('branch:forgetDeleted', (_e, repo, { name, remote } = {}) => {
  const s = loadSettings();
  s.deletedLog[repo] = (s.deletedLog[repo] || []).filter((d) => !(d.name === name && d.remote === (remote || null)));
  if (!s.deletedLog[repo].length) delete s.deletedLog[repo];
  saveSettings(s);
  return true;
});

ipcMain.handle('branch:delete', async (_e, repo, { name, remote, force } = {}) => {
  name = String(name || '');
  if (!name || name.startsWith('-')) throw new Error('Ungültiger Branchname.');
  if (remote) {
    const parts = await splitRemoteBranch(repo, name);
    if (!parts) throw new Error(`„${name}“ ist kein Remote-Branch.`);
    const hash = await refHash(repo, `refs/remotes/${name}`);
    await git(repo, ['push', parts.remote, '--delete', parts.branch], { timeout: 180000 });
    logDeleted(repo, { name: parts.branch, hash, remote: parts.remote });
    return { deleted: name };
  }
  const localHash = await refHash(repo, `refs/heads/${name}`);
  const head = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
  if (head === name) throw new Error(`„${name}“ ist gerade ausgecheckt und kann nicht gelöscht werden. Wechsle vorher auf einen anderen Branch.`);
  try {
    await git(repo, ['branch', force ? '-D' : '-d', name]);
  } catch (err) {
    if (/not fully merged/i.test(err.message)) {
      const e2 = new Error(`NOT_MERGED: „${name}“ enthält Commits, die in keinem anderen Branch stecken.`);
      throw e2;
    }
    throw err;
  }
  logDeleted(repo, { name, hash: localHash, remote: null });
  return { deleted: name };
});

ipcMain.handle('branch:checkout', async (_e, repo, name) => {
  name = String(name || '');
  if (!name || name.startsWith('-')) throw new Error('Ungültiger Branchname.');
  await git(repo, ['checkout', name]);
  return true;
});

function ghCommand() {
  const std = 'C:\\Program Files\\GitHub CLI\\gh.exe';
  return process.platform === 'win32' && fs.existsSync(std) ? std : 'gh';
}

function gh(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(ghCommand(), args, { cwd, windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.message = err.code === 'ENOENT' ? 'ENOENT' : (stderr || err.message || '').trim();
        return reject(err);
      }
      resolve(stdout);
    });
  });
}

/** Web-Adresse des GitHub-Repositorys (aus der Remote-URL), sonst null. */
async function githubUrl(repo, remote = 'origin') {
  const url = (await git(repo, ['remote', 'get-url', remote]).catch(() => '')).trim();
  const m = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?\/?$/i.exec(url);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

ipcMain.handle('pr:info', async (_e, repo) => {
  const remotes = await remotesOf(repo);
  const remote = remotes.includes('origin') ? 'origin' : remotes[0] || null;
  const web = remote ? await githubUrl(repo, remote) : null;
  const ghOk = await gh(repo, ['--version']).then(() => true, () => false);
  return { remote, web, gh: ghOk };
});

/** PR merken: nach dem Mergen den Branch (Remote, und lokal falls vorhanden) löschen. */
function watchPr(repo, url, remote, branch, localBranch) {
  if (!url) return;
  const s = loadSettings();
  const list = (s.prWatch[repo] || []).filter((w) => w.url !== url);
  list.push({ url, remote, branch, local: localBranch || null, since: Date.now() });
  s.prWatch[repo] = list;
  saveSettings(s);
}

/**
 * Gemerkte PRs prüfen: gemergt -> Branch löschen; geschlossen ohne Merge -> vergessen.
 * Liefert, was passiert ist, damit die Oberfläche es melden kann.
 */
async function checkPrWatch(repo) {
  const list = loadSettings().prWatch[repo] || [];
  if (!list.length) return [];
  const done = [];
  const keep = [];
  for (const w of list) {
    let info;
    try {
      info = JSON.parse(await gh(repo, ['pr', 'view', w.url, '--json', 'state,number,headRefOid']));
    } catch {
      keep.push(w); // offline o. Ä.: später erneut prüfen
      continue;
    }
    if (info.state === 'OPEN') { keep.push(w); continue; }
    if (info.state !== 'MERGED') { done.push({ pr: info.number, branch: w.branch, closed: true }); continue; }
    const res = { pr: info.number, branch: w.branch, remoteDeleted: false, localDeleted: false, errors: [] };
    try {
      const remoteHash = (await refHash(repo, `refs/remotes/${w.remote}/${w.branch}`)) || info.headRefOid;
      await git(repo, ['push', w.remote, '--delete', w.branch], { timeout: 180000 });
      res.remoteDeleted = true;
      logDeleted(repo, { name: w.branch, hash: remoteHash, remote: w.remote });
    } catch (err) {
      if (/remote ref does not exist|unable to delete/i.test(err.message)) res.remoteDeleted = true; // schon weg
      else res.errors.push(err.message);
    }
    if (w.local) {
      const head = (await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']).catch(() => '')).trim();
      const exists = await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${w.local}`]).then(() => true, () => false);
      const localHash = exists ? (await git(repo, ['rev-parse', `refs/heads/${w.local}`]).catch(() => '')).trim() : '';
      if (exists && head !== w.local && localHash === info.headRefOid) {
        // Steht genau auf dem gemergten PR-Stand: -D ist sicher (auch bei Squash-/Rebase-Merges)
        await git(repo, ['branch', '-D', w.local]).then(() => {
          res.localDeleted = true;
          logDeleted(repo, { name: w.local, hash: localHash, remote: null });
        }, (err) => res.errors.push(err.message));
      } else if (exists && head !== w.local) {
        res.errors.push(`Lokaler Branch „${w.local}“ hat Commits, die nicht im PR sind, und bleibt bestehen.`);
      } else if (exists) {
        res.errors.push(`Lokaler Branch „${w.local}“ ist ausgecheckt und bleibt bestehen.`);
      }
    }
    if (res.remoteDeleted || res.errors.length === 0) done.push(res);
    else keep.push(w);
  }
  const s = loadSettings();
  if (keep.length) s.prWatch[repo] = keep;
  else delete s.prWatch[repo];
  saveSettings(s);
  return done;
}

ipcMain.handle('pr:checkWatch', (_e, repo) => checkPrWatch(repo));
ipcMain.handle('pr:watchList', (_e, repo) => loadSettings().prWatch[repo] || []);
ipcMain.handle('pr:unwatch', (_e, repo, url) => {
  const s = loadSettings();
  s.prWatch[repo] = (s.prWatch[repo] || []).filter((w) => w.url !== url);
  if (!s.prWatch[repo].length) delete s.prWatch[repo];
  saveSettings(s);
  return s.prWatch[repo] || [];
});

/** Voller Ref-Name eines Branches; mit preferRemote der Stand auf dem Remote, falls vorhanden. */
async function branchRef(repo, name, remote, preferRemote) {
  const exists = (ref) => git(repo, ['show-ref', '--verify', '--quiet', ref]).then(() => true, () => false);
  const refs = [`refs/heads/${name}`, `refs/remotes/${name}`];
  if (preferRemote && remote) refs.unshift(`refs/remotes/${remote}/${name}`);
  for (const ref of refs) if (await exists(ref)) return ref;
  throw new Error(`Branch nicht gefunden: ${name}`);
}

/** Lässt die KI beschreiben, was der Quell-Branch gegenüber dem Ziel ändert. */
ipcMain.handle('pr:describe', async (_e, repo, { head, base, title } = {}) => {
  head = String(head || ''); base = String(base || '');
  if (!head || !base) throw new Error('Quelle und Ziel des Pull Requests angeben.');
  const remotes = await remotesOf(repo);
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  // Ziel: Stand auf dem Remote – damit vergleicht auch GitHub, das lokale Ziel kann veraltet sein
  const baseRef = await branchRef(repo, base, remote, true);
  const headRef = await branchRef(repo, head, remote, false);
  const changes = await collectChanges(git, repo, baseRef, headRef);
  const prompt = descriptionPrompt({ head, base, title: String(title || ''), changes, lang: loadSettings().language });
  const text = await assistant.ask(repo, prompt, { timeout: 240000, failed: 'Beschreibung fehlgeschlagen.' });
  if (!text) throw new Error('Die KI hat keine Beschreibung geliefert. Versuche es erneut.');
  return text;
});

ipcMain.handle('pr:create', async (_e, repo, { head, base, title, body, draft, deleteAfterMerge } = {}) => {
  head = String(head || ''); base = String(base || '');
  if (!head || !base || head.startsWith('-') || base.startsWith('-')) throw new Error('Quelle und Ziel des Pull Requests angeben.');
  const remotes = await remotesOf(repo);
  const remote = remotes.includes('origin') ? 'origin' : remotes[0];
  if (!remote) throw new Error('Das Repository hat kein Remote – ein Pull Request ist nicht möglich.');
  const strip = async (n) => (await splitRemoteBranch(repo, n))?.branch || n;
  const headName = await strip(head);
  const baseName = await strip(base);
  if (headName === baseName) throw new Error('Quelle und Ziel sind derselbe Branch.');

  // Lokalen Branch vorher pushen, damit GitHub ihn kennt
  const isLocal = await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${head}`]).then(() => true, () => false);
  if (isLocal) await git(repo, ['push', '-u', remote, headName], { timeout: 180000 });

  const web = await githubUrl(repo, remote);
  const args = ['pr', 'create', '--head', headName, '--base', baseName, '--title', String(title || headName), '--body', String(body || '')];
  if (draft) args.push('--draft');
  try {
    const out = await gh(repo, args);
    const url = /https:\/\/\S+/.exec(out)?.[0] || null;
    if (deleteAfterMerge) watchPr(repo, url, remote, headName, isLocal ? head : null);
    return { url, created: true, watching: !!(deleteAfterMerge && url) };
  } catch (err) {
    // Ohne GitHub CLI: Vergleichsseite im Browser öffnen
    if (err.message === 'ENOENT' && web) {
      const url = `${web}/compare/${encodeURI(baseName)}...${encodeURI(headName)}?expand=1`;
      shell.openExternal(url);
      return { url, created: false };
    }
    const existing = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(err.message)?.[0];
    if (existing) {
      if (deleteAfterMerge) watchPr(repo, existing, remote, headName, isLocal ? head : null);
      return { url: existing, created: false, existed: true, watching: !!deleteAfterMerge };
    }
    throw err;
  }
});

ipcMain.handle('open-external', (_e, url) => {
  if (/^https:\/\//.test(String(url))) shell.openExternal(String(url));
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
