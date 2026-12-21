'use strict';

// KI-Assistent: steuert pro Repository eine Claude-Code-Sitzung ("claude" CLI)
// über das stream-json-Protokoll. Werkzeugaufrufe, die eine Erlaubnis brauchen,
// landen hier (can_use_tool) und werden – außer reinen Lesebefehlen – dem
// Nutzer im Chat zur Bestätigung vorgelegt.

const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TOOLS = ['Bash', 'Read', 'Glob', 'Grep', 'Edit', 'Write', 'AskUserQuestion'];
const AUTO_TOOLS = new Set(['Read', 'Glob', 'Grep']);

// ---------- Lesende Befehle erkennen ----------
const READONLY_GIT = new Set([
  'status', 'log', 'show', 'diff', 'shortlog', 'describe', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree',
  'blame', 'merge-base', 'cat-file', 'for-each-ref', 'show-ref', 'count-objects', 'grep', 'whatchanged', 'name-rev', 'version', 'help',
]);

function isReadOnlyGit(cmd) {
  const c = cmd.trim();
  // Verkettung, Umleitung, Subshells -> immer nachfragen
  if (/[;&|<>`]|\$\(|\r|\n/.test(c)) return false;
  const tokens = c.split(/\s+/);
  if (tokens[0] !== 'git') return false;
  let i = 1;
  // globale Optionen wie "-C pfad" oder "--no-pager" überspringen
  // ("-c key=value" kann z. B. einen Pager/Programm setzen -> nachfragen)
  while (tokens[i] && tokens[i].startsWith('-')) {
    if (tokens[i] === '-c' || tokens[i].startsWith('--config-env') || tokens[i].startsWith('--exec-path')) return false;
    if (tokens[i] === '-C') i++;
    i++;
  }
  const sub = tokens[i];
  const rest = tokens.slice(i + 1);
  if (!sub) return true;
  if (READONLY_GIT.has(sub)) return !rest.some((t) => /^(--output|-O|--open-files-in-pager|--ext-diff)/.test(t));
  if (sub === 'branch') {
    const flags = rest.filter((t) => t.startsWith('-'));
    const okFlag = /^(-a|-r|-v|-vv|--all|--remotes|--list|-l|--merged|--no-merged|--contains|--no-contains|--points-at|--show-current|--sort=.*|--format=.*|--color.*|--no-color)$/;
    if (!flags.every((t) => okFlag.test(t))) return false;
    // "git branch name" würde einen Branch anlegen – Argumente nur mit Filter-Optionen
    const hasArgs = rest.some((t) => !t.startsWith('-'));
    return !hasArgs || flags.some((t) => /^(--list|-l|--merged|--no-merged|--contains|--no-contains|--points-at)$/.test(t));
  }
  if (sub === 'tag') return rest.length === 0 || rest.every((t) => /^(-l|--list|-n\d*|--contains|--sort=.*)$/.test(t));
  if (sub === 'remote') return rest.length === 0 || (rest.length === 1 && rest[0] === '-v') || rest[0] === 'show' || rest[0] === 'get-url';
  if (sub === 'stash') return rest[0] === 'list' || rest[0] === 'show';
  if (sub === 'reflog') return !['expire', 'delete'].includes(rest[0]);
  if (sub === 'config') return rest.some((t) => ['--get', '--get-all', '--list', '-l', '--get-regexp'].includes(t));
  if (sub === 'worktree') return rest[0] === 'list';
  return false;
}

function needsConfirmation(toolName, input) {
  if (AUTO_TOOLS.has(toolName)) return false;
  if (toolName === 'Bash') return !isReadOnlyGit(String(input?.command || ''));
  return true;
}

// ---------- claude finden ----------
function claudeCommand() {
  const local = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  return fs.existsSync(local) ? local : 'claude';
}

function gitVersion(cwd) {
  return new Promise((resolve) => {
    execFile('git', ['--version'], { cwd, windowsHide: true }, (err, out) => resolve(err ? '' : out.trim()));
  });
}

function descriptionRule(lang) {
  if (lang === 'en') {
    return 'Der Nutzer will verstehen, was ausgeführt wird. Fülle deshalb bei JEDEM Bash-Aufruf das Feld "description" mit einer kurzen Erklärung nach ASD-STE100 (Simplified Technical English): 1–2 englische Sätze, Aktiv, Präsens, höchstens 20 Wörter pro Satz, nur einfache Wörter aus dem STE-Wörterbuch; Befehls- und Branchnamen sind technische Namen. Sage, was der Befehl tut und warum du ihn jetzt brauchst; verändert er etwas, nenne das Ergebnis (z. B. "This command deletes the local branch x. The commits stay in main."). Bevorzuge einfache Einzelbefehle statt langer verketteter Einzeiler. Vor dem Bearbeiten oder Schreiben einer Datei erkläre in einem Satz, was du daran änderst.';
  }
  return 'Der Nutzer will verstehen, was ausgeführt wird. Fülle deshalb bei JEDEM Bash-Aufruf das Feld "description" mit einer kurzen Erklärung AUF DEUTSCH in einfacher technischer Sprache (Regeln wie ASD-STE100, aber auf Deutsch): 1–2 deutsche Sätze, Aktiv, Präsens, höchstens 20 Wörter pro Satz, einfache Wörter, ein Gedanke pro Satz; Befehls- und Branchnamen bleiben unverändert. Sage, was der Befehl tut und warum du ihn jetzt brauchst; verändert er etwas, nenne das Ergebnis (z. B. "Der Befehl löscht den lokalen Branch x. Die Commits bleiben in main."). Schreibe die description NIEMALS auf Englisch. Bevorzuge einfache Einzelbefehle statt langer verketteter Einzeiler. Vor dem Bearbeiten oder Schreiben einer Datei erkläre in einem Satz, was du daran änderst.';
}

function systemPrompt(repo, gitVer, lang = 'de') {
  return [
    'Du bist der KI-Assistent der Desktop-App "Git Branch Viewer".',
    `Arbeitsverzeichnis ist das Git-Repository ${repo}. Der Nutzer gibt dir Befehle oder Aufgaben (meist auf Deutsch), die du in diesem Repository ausführst.`,
    'Führe Git- und Shell-Befehle mit dem Bash-Werkzeug aus, statt sie nur vorzuschlagen. Jeder Befehl, der etwas verändert, wird dem Nutzer vor der Ausführung zur Bestätigung angezeigt – frag deshalb nicht zusätzlich im Text um Erlaubnis.',
    'Wird ein Werkzeugaufruf ohne weitere Nachricht abgelehnt, versuche ihn nicht erneut, sondern frag kurz nach, wie es weitergehen soll.',
    'Enthält eine Ablehnung eine Rückfrage oder einen Änderungswunsch des Nutzers, wurde der Befehl NICHT ausgeführt: beantworte die Rückfrage kurz im Text bzw. setze den Änderungswunsch um und schlage den (angepassten) Befehl danach erneut als Werkzeugaufruf vor, damit der Nutzer ihn bestätigen kann. Bei einer reinen Frage schlage denselben Befehl nach der Antwort erneut vor, sofern der Nutzer nichts anderes will.',
    'Destruktive Befehle (reset --hard, push --force, clean, Branch löschen, Historie umschreiben) nur, wenn der Nutzer das ausdrücklich will; weise auf das Risiko hin.',
    'Für Rückfragen mit festen Antwortmöglichkeiten nutze das Werkzeug AskUserQuestion.',
    descriptionRule(lang),
    lang === 'en'
      ? 'Answer briefly in English, with a short result instead of long explanations. The commit graph of the app refreshes automatically after each answer.'
      : 'Antworte IMMER auf Deutsch – auch wenn Befehlsausgaben, Dateien oder Fehlermeldungen englisch sind. Antworte knapp, mit kurzem Ergebnis statt langer Erklärungen. Der Commit-Graph der App aktualisiert sich nach jeder Antwort automatisch.',
    gitVer ? `Installierte Git-Version: ${gitVer}. Nutze nur Befehle, die diese Version kennt (vor 2.23 gibt es z. B. kein "git switch"/"git restore" – dann "git checkout").` : '',
  ].filter(Boolean).join('\n');
}

// ---------- Sitzungen ----------
class Session {
  constructor(repo, send, opts = {}) {
    this.repo = repo;
    this.opts = opts;
    this.send = (type, data = {}) => send({ repo, type, ...data });
    this.proc = null;
    this.sessionId = null;
    this.buf = '';
    this.pending = new Map(); // request_id -> { tool, input }
    this.busy = false;
    this.autoApprove = false;
    this.stopping = false;
  }

  lang() {
    return this.opts.getLanguage?.() === 'en' ? 'en' : 'de';
  }

  async start() {
    const gitVer = await gitVersion(this.repo);
    this.startedLang = this.lang();
    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--permission-prompt-tool', 'stdio',
      '--tools', TOOLS.join(','),
      '--append-system-prompt', systemPrompt(this.repo, gitVer, this.startedLang),
    ];
    if (this.sessionId) args.push('--resume', this.sessionId);

    this.buf = '';
    this.stopping = false;
    const cmd = this.opts.command || claudeCommand();
    const proc = spawn(cmd, [...(this.opts.prefixArgs || []), ...args], { cwd: this.repo, windowsHide: true, env: process.env });
    this.proc = proc;
    let stderr = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (d) => this.onData(d));
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.on('error', (err) => {
      this.send('error', {
        message: err.code === 'ENOENT'
          ? 'Das Programm "claude" (Claude Code) wurde nicht gefunden. Installiere Claude Code und melde dich mit "claude auth login" an.'
          : `Claude Code konnte nicht gestartet werden: ${err.message}`,
      });
    });
    proc.on('exit', (code) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.denyAllPending();
      if (this.busy) {
        this.busy = false;
        if (!this.stopping) {
          this.send('error', { message: `Claude Code wurde beendet (Code ${code}). ${stderr.trim().slice(-600)}`.trim() });
        }
        this.send('done', { stopped: this.stopping });
      }
    });
  }

  write(obj) {
    if (this.proc?.stdin.writable) this.proc.stdin.write(JSON.stringify(obj) + '\n');
  }

  async prompt(text) {
    if (this.busy) throw new Error('Der Assistent arbeitet noch.');
    // Sprache geändert: Sitzung mit neuer Anweisung fortsetzen (Verlauf bleibt über --resume)
    if (this.proc && this.startedLang !== this.lang()) {
      const old = this.proc;
      this.proc = null;
      old.kill();
    }
    if (!this.proc) await this.start();
    this.busy = true;
    this.send('busy');
    this.write({ type: 'user', message: { role: 'user', content: text } });
  }

  onData(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      this.handle(msg);
    }
  }

  handle(msg) {
    switch (msg.type) {
      case 'system':
        if (msg.subtype === 'init' && msg.session_id) this.sessionId = msg.session_id;
        break;
      case 'assistant':
        for (const block of msg.message?.content || []) {
          if (block.type === 'text' && block.text.trim()) this.send('text', { text: block.text });
          if (block.type === 'tool_use' && block.name !== 'AskUserQuestion') {
            this.send('tool', { id: block.id, name: block.name, input: block.input });
          }
        }
        break;
      case 'user':
        for (const block of Array.isArray(msg.message?.content) ? msg.message.content : []) {
          if (block.type !== 'tool_result') continue;
          const content = Array.isArray(block.content)
            ? block.content.map((c) => c.text || '').join('\n')
            : String(block.content ?? '');
          this.send('toolResult', { id: block.tool_use_id, output: content.slice(0, 20000), isError: !!block.is_error });
        }
        break;
      case 'result':
        this.busy = false;
        if (msg.is_error && msg.result) this.send('error', { message: friendlyError(msg.result) });
        this.send('done', { cost: msg.total_cost_usd, turns: msg.num_turns });
        break;
      case 'control_request':
        this.onControlRequest(msg);
        break;
      default:
        break;
    }
  }

  onControlRequest(msg) {
    const req = msg.request || {};
    if (req.subtype !== 'can_use_tool') {
      this.write({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: `Nicht unterstützt: ${req.subtype}` } });
      return;
    }
    const tool = req.tool_name;
    const input = req.input || {};
    if (tool === 'AskUserQuestion') {
      this.pending.set(msg.request_id, { tool, input });
      this.send('question', { requestId: msg.request_id, questions: input.questions || [] });
      return;
    }
    if (this.autoApprove || !needsConfirmation(tool, input)) {
      this.allow(msg.request_id, input);
      return;
    }
    this.pending.set(msg.request_id, { tool, input });
    this.send('permission', { requestId: msg.request_id, tool, input, toolUseId: req.tool_use_id });
  }

  allow(requestId, input) {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'allow', updatedInput: input } } });
  }

  deny(requestId, message) {
    this.write({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response: { behavior: 'deny', message } } });
  }

  respond(requestId, { approve, answers, feedback }) {
    const p = this.pending.get(requestId);
    if (!p) return false;
    this.pending.delete(requestId);
    const note = String(feedback || '').trim();
    if (p.tool === 'AskUserQuestion') {
      if (answers) this.allow(requestId, { ...p.input, answers });
      else this.deny(requestId, 'Der Nutzer hat die Frage nicht beantwortet.');
    } else if (approve) {
      this.allow(requestId, p.input);
    } else if (note) {
      this.deny(requestId,
        'Der Befehl wurde NICHT ausgeführt. Der Nutzer hat vor der Bestätigung eine Rückfrage oder einen Änderungswunsch:\n\n' +
        `"${note}"\n\n` +
        'Beantworte die Rückfrage bzw. setze den Änderungswunsch um und schlage den (angepassten) Befehl danach erneut zur Bestätigung vor.');
    } else {
      this.deny(requestId, 'Der Nutzer hat diese Aktion abgelehnt.');
    }
    return true;
  }

  denyAllPending() {
    for (const id of this.pending.keys()) this.send('permissionClosed', { requestId: id });
    this.pending.clear();
  }

  stop() {
    if (!this.proc) return;
    this.stopping = true;
    this.proc.kill();
  }

  reset() {
    this.stop();
    this.sessionId = null;
  }
}

function friendlyError(text) {
  if (/authenticat|log ?in|auth login|setup-token/i.test(text)) {
    return `${text}\n\nMelde dich über den Konto-Knopf oben im Chat (oder „Jetzt anmelden“) bei Claude an und versuche es dann erneut.`;
  }
  return text;
}

// ---------- Einzelne Frage an die KI (eigener, werkzeugloser Aufruf) ----------
function explainPromptDe(repo, tool, input = {}) {
  let what;
  if (tool === 'Bash') what = `diesen Shell-Befehl:\n\n${input.command}`;
  else if (tool === 'Edit') what = `diese Änderung an der Datei ${input.file_path}:\n\nALT:\n${String(input.old_string).slice(0, 3000)}\n\nNEU:\n${String(input.new_string).slice(0, 3000)}`;
  else if (tool === 'Write') what = `das Schreiben der Datei ${input.file_path} mit diesem Inhalt (Auszug):\n\n${String(input.content).slice(0, 3000)}`;
  else what = `den Werkzeugaufruf ${tool} mit ${JSON.stringify(input).slice(0, 2000)}`;
  return [
    `Erkläre ${what}`,
    '',
    `Er läuft im Git-Repository ${repo}. Der Leser kennt Git noch kaum.`,
    '',
    'Schreibe die Erklärung AUF DEUTSCH in einfacher technischer Sprache. Halte dich an diese Regeln (angelehnt an ASD-STE100):',
    '- Nutze einfache, eindeutige Wörter. Befehls-, Options-, Branch- und Dateinamen bleiben unverändert.',
    '- Beschreibende Sätze haben höchstens 25 Wörter, Anweisungen höchstens 20 Wörter.',
    '- Ein Gedanke pro Satz. Nutze das Aktiv und einfache Zeitformen (Präsens, Perfekt, Futur).',
    '- Keine Füllwörter, keine verschachtelten Nebensätze.',
    '- Schreibe Warnungen als klare Anweisung und nenne dann den Grund.',
    '',
    'Nutze dieses Format (Markdown, kurz):',
    '1. Ein Satz: was der Befehl tut.',
    '2. "**Teile:**" eine Aufzählung. Eine kurze Zeile für jeden Teil des Befehls (Unterbefehle, Optionen, Schleifen, Variablen) in Reihenfolge.',
    '3. "**Ergebnis:**" was sich im Repository oder auf GitHub ändert, oder dass der Befehl nur Daten liest.',
    '4. "**Rückgängig:**" ob und wie man die Änderung rückgängig macht.',
    'Schreibe keine Einleitung. Stelle keine Fragen. Antworte ausschließlich auf Deutsch.',
  ].join('\n');
}

function explainPrompt(repo, tool, input = {}, lang = 'de') {
  if (lang !== 'en') return explainPromptDe(repo, tool, input);
  let what;
  if (tool === 'Bash') what = `this shell command:\n\n${input.command}`;
  else if (tool === 'Edit') what = `this change to the file ${input.file_path}:\n\nOLD:\n${String(input.old_string).slice(0, 3000)}\n\nNEW:\n${String(input.new_string).slice(0, 3000)}`;
  else if (tool === 'Write') what = `writing the file ${input.file_path} with this content (extract):\n\n${String(input.content).slice(0, 3000)}`;
  else what = `the tool call ${tool} with ${JSON.stringify(input).slice(0, 2000)}`;
  return [
    `Explain ${what}`,
    '',
    `It runs in the Git repository ${repo}. The reader is new to Git.`,
    '',
    'Write the explanation in ASD-STE100 Simplified Technical English. Obey these rules:',
    '- Use only approved STE words with their approved meaning. Use command names, option names, branch names and file names as technical names.',
    '- Write descriptive sentences with a maximum of 25 words. Write instructions with a maximum of 20 words.',
    '- Write one topic in one sentence. Use the active voice and the simple tenses (present, past, future).',
    '- Do not use -ing forms or phrasal verbs. Use articles ("the", "a") where possible.',
    '- Write warnings and cautions as a clear instruction, then give the reason.',
    '',
    'Use this format (Markdown, short):',
    '1. One sentence: what the command does.',
    '2. "**Parts:**" a bullet list. Give one short line for each part of the command (subcommands, options, loops, variables) in sequence.',
    '3. "**Result:**" what changes in the repository or on GitHub, or that the command only reads data.',
    '4. "**Undo:**" if you can undo the change, and how.',
    'Do not write an introduction. Do not ask questions.',
  ].join('\n');
}

function ask(repo, prompt, opts = {}, { timeout = 120000, failed = 'Anfrage fehlgeschlagen.' } = {}) {
  return new Promise((resolve, reject) => {
    const cmd = opts.command || claudeCommand();
    const proc = spawn(cmd, [...(opts.prefixArgs || []), '-p', '--tools', '', '--strict-mcp-config', '--output-format', 'json'], { cwd: repo, windowsHide: true, env: process.env });
    let out = '';
    let err = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill(); }, timeout);
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    // Beendet sich claude vor dem Lesen der Eingabe, meldet "close" den Fehler
    proc.stdin.on('error', () => {});
    proc.stdout.on('data', (d) => { out += d; });
    proc.stderr.on('data', (d) => { err += d; });
    proc.on('error', (e) => { clearTimeout(timer); reject(new Error(e.code === 'ENOENT' ? 'Claude Code ("claude") wurde nicht gefunden.' : e.message)); });
    proc.on('close', () => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('Claude Code hat nicht rechtzeitig geantwortet. Versuche es erneut.'));
      let res;
      try { res = JSON.parse(out); } catch { return reject(new Error((err || out || 'Keine Antwort von Claude Code.').trim().slice(-600))); }
      if (res.is_error) return reject(new Error(friendlyError(res.result || failed)));
      resolve(String(res.result || '').trim());
    });
    proc.stdin.end(prompt);
  });
}

function explain(repo, tool, input, opts = {}) {
  const lang = opts.getLanguage?.() === 'en' ? 'en' : 'de';
  return ask(repo, explainPrompt(repo, tool, input, lang), opts, { failed: 'Erklärung fehlgeschlagen.' });
}

// ---------- Anmeldung bei Claude Code ----------
function authStatus(opts = {}) {
  return new Promise((resolve) => {
    const cmd = opts.command || claudeCommand();
    execFile(cmd, [...(opts.prefixArgs || []), 'auth', 'status', '--json'], { windowsHide: true, timeout: 30000 }, (err, out) => {
      if (err && err.code === 'ENOENT') return resolve({ installed: false, loggedIn: false });
      let s;
      try { s = JSON.parse(out); } catch { return resolve({ installed: true, loggedIn: false, error: String(err?.message || out || '').trim().slice(0, 300) }); }
      resolve({
        installed: true,
        loggedIn: !!s.loggedIn,
        email: s.email || null,
        authMethod: s.authMethod || null,
        plan: s.subscriptionType || s.planTier || null,
        expiresAt: s.loginExpiresAt || null,
      });
    });
  });
}

/** Startet "claude auth login" und meldet Ausgabe, Link und Ergebnis über send(). */
function createLogin(send, opts, onSuccess) {
  let proc = null;
  const emit = (data) => send({ type: 'auth', ...data });
  return {
    start(mode = 'claudeai') {
      if (proc) return;
      const cmd = opts.command || claudeCommand();
      const args = [...(opts.prefixArgs || []), 'auth', 'login', mode === 'console' ? '--console' : '--claudeai'];
      let buf = '';
      let sentUrl = false;
      const p = spawn(cmd, args, { windowsHide: true, env: process.env });
      proc = p;
      emit({ phase: 'started' });
      const onOut = (d) => {
        buf += d;
        const url = /https:\/\/\S+/.exec(buf)?.[0];
        if (url && !sentUrl) { sentUrl = true; emit({ phase: 'url', url }); }
        emit({ phase: 'output', text: String(d) });
      };
      p.stdout.on('data', onOut);
      p.stderr.on('data', onOut);
      p.on('error', (err) => {
        if (proc === p) proc = null;
        emit({ phase: 'done', ok: false, message: err.code === 'ENOENT' ? 'Claude Code ("claude") wurde nicht gefunden.' : err.message });
      });
      p.on('exit', async (code, signal) => {
        if (proc !== p) return;
        proc = null;
        const status = await authStatus(opts);
        const ok = code === 0 && status.loggedIn;
        if (ok) onSuccess();
        emit({ phase: 'done', ok, cancelled: !!signal, status, message: ok ? '' : buf.trim().split('\n').slice(-3).join('\n') });
      });
    },
    code(text) {
      if (proc?.stdin.writable) proc.stdin.write(String(text).trim() + '\n');
    },
    cancel() {
      if (proc) proc.kill();
    },
  };
}

function logout(opts = {}) {
  return new Promise((resolve) => {
    const cmd = opts.command || claudeCommand();
    execFile(cmd, [...(opts.prefixArgs || []), 'auth', 'logout'], { windowsHide: true, timeout: 30000 }, () => resolve(authStatus(opts)));
  });
}

function createAssistant(send, opts = {}) {
  const sessions = new Map();
  const get = (repo) => {
    if (!sessions.has(repo)) sessions.set(repo, new Session(repo, send, opts));
    return sessions.get(repo);
  };
  // Nach einer neuen Anmeldung ruhende Sitzungen beenden, damit sie die neuen
  // Zugangsdaten laden (der Verlauf bleibt über --resume erhalten).
  const restartIdle = () => { for (const s of sessions.values()) if (!s.busy) s.stop(); };
  const login = createLogin(send, opts, restartIdle);
  return {
    authStatus: () => authStatus(opts),
    login: (mode) => login.start(mode),
    loginCode: (code) => login.code(code),
    loginCancel: () => login.cancel(),
    logout: async () => { restartIdle(); return logout(opts); },
    prompt: (repo, text) => get(repo).prompt(text),
    respond: (repo, requestId, answer) => get(repo).respond(requestId, answer),
    stop: (repo) => get(repo).stop(),
    reset: (repo) => get(repo).reset(),
    setAutoApprove: (repo, on) => { get(repo).autoApprove = !!on; },
    explain: (repo, tool, input) => explain(repo, tool, input, opts),
    ask: (repo, prompt, options) => ask(repo, prompt, opts, options),
    disposeAll: () => { for (const s of sessions.values()) s.stop(); },
  };
}

module.exports = { createAssistant, isReadOnlyGit };
