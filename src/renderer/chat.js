'use strict';

// KI-Chat-Panel: Befehle an Claude Code schicken, Werkzeugaufrufe anzeigen
// und Bestätigungen/Rückfragen beantworten. Pro Repository ein eigener Verlauf.
(() => {
  const api = window.api.assistant;
  const $ = (id) => document.getElementById(id);
  const els = {
    panel: $('chat'), toggle: $('btn-chat'), close: $('btn-chat-close'), reset: $('btn-chat-reset'),
    log: $('chat-log'), input: $('chat-input'), send: $('chat-send'), repo: $('chat-repo'),
    auto: $('chat-auto'), empty: $('chat-empty'),
  };

  const chats = new Map(); // repo -> { entries: [], busy, auto }
  const chatOf = (repo) => {
    if (!chats.has(repo)) chats.set(repo, { entries: [], busy: false, auto: false });
    return chats.get(repo);
  };
  const currentRepo = () => window.App?.getRepo() || null;
  const AUTH_ERROR = /authenticat|auth login|setup-token|not logged in|anmelden/i;

  // ---------- Claude-Konto (Anmeldung) ----------
  const auth = { status: null, login: null, error: '', panelOpen: false };
  const authBtn = $('btn-auth');
  const authPanel = $('auth-panel');
  const dateFmt = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium' });

  async function refreshAuth() {
    try { auth.status = await api.authStatus(); } catch { auth.status = null; }
    renderAuth();
  }

  function renderAuth() {
    const s = auth.status;
    authBtn.classList.toggle('ok', !!s?.loggedIn);
    authBtn.classList.toggle('bad', !!s && !s.loggedIn);
    authBtn.title = s?.loggedIn
      ? `Bei Claude angemeldet${s.email ? ` als ${s.email}` : ''} – Klick: Konto verwalten`
      : 'Nicht bei Claude angemeldet – Klick zum Anmelden';
    authPanel.classList.toggle('hidden', !auth.panelOpen);
    if (!auth.panelOpen) return;

    const L = auth.login;
    let html;
    if (L) {
      html = `
        <div class="auth-title">Anmeldung läuft…</div>
        <p>Im Browser hat sich die Anmeldeseite von Claude geöffnet. Melde dich dort an und bestätige den Zugriff – danach geht es hier automatisch weiter.</p>
        ${L.url ? `<p><a class="link" href="${esc(L.url)}" target="_blank">Anmeldeseite öffnen</a>, falls sich kein Browser geöffnet hat.</p>` : ''}
        <p class="muted">Zeigt die Seite einen Code an, füge ihn hier ein:</p>
        <div class="auth-code-row">
          <input id="auth-code" class="input" placeholder="Code einfügen" autocomplete="off" />
          <button class="btn" data-act="code">Code senden</button>
        </div>
        <div class="c-actions"><button class="btn" data-act="cancel">Abbrechen</button></div>`;
    } else if (s && !s.installed) {
      html = `
        <div class="auth-title">Claude Code ist nicht installiert</div>
        <p>Der KI-Assistent braucht Claude Code. Installiere es (<a class="link" href="https://claude.com/claude-code" target="_blank">claude.com/claude-code</a>) und öffne dieses Fenster dann erneut.</p>`;
    } else if (s?.loggedIn) {
      const details = [
        s.email && `als <b>${esc(s.email)}</b>`,
        s.plan && `Plan: ${esc(String(s.plan).replace(/^./, (c) => c.toUpperCase()))}`,
        s.authMethod === 'console' || s.authMethod === 'api_key' ? 'API-Konto (Console)' : null,
        s.expiresAt && `gültig bis ${esc(dateFmt.format(new Date(s.expiresAt)))}`,
      ].filter(Boolean);
      html = `
        <div class="auth-title"><span class="auth-ok">●</span> Bei Claude angemeldet</div>
        <p>${details.join(' · ')}</p>
        <div class="c-actions">
          <button class="btn" data-act="login">Neu anmelden / Konto wechseln</button>
          <button class="btn" data-act="logout">Abmelden</button>
        </div>`;
    } else {
      html = `
        <div class="auth-title"><span class="auth-bad">●</span> Nicht bei Claude angemeldet</div>
        <p>Melde dich an, damit der KI-Assistent arbeiten kann. Es öffnet sich dein Browser mit der Anmeldeseite von Claude.</p>
        <div class="c-actions">
          <button class="btn primary" data-act="login">Mit Claude-Abo anmelden</button>
          <button class="btn" data-act="login-console" title="Abrechnung nach Verbrauch über ein Anthropic-Console-Konto">Mit API-Konto (Console)</button>
        </div>`;
    }
    if (auth.error) html += `<div class="auth-error">${md(auth.error)}</div>`;
    html += `<button class="icon-btn auth-close" data-act="close" title="Schließen">${window.Icons.icon('x')}</button>`;
    authPanel.innerHTML = html;

    const on = (act, fn) => authPanel.querySelector(`[data-act="${act}"]`)?.addEventListener('click', fn);
    on('login', () => startLogin('claudeai'));
    on('login-console', () => startLogin('console'));
    on('cancel', () => api.loginCancel());
    on('close', () => { auth.panelOpen = false; renderAuth(); });
    on('logout', async () => {
      if (!window.confirm('Von Claude abmelden? Der KI-Assistent funktioniert dann erst nach erneuter Anmeldung.')) return;
      auth.status = await api.logout();
      renderAuth();
    });
    const codeInput = authPanel.querySelector('#auth-code');
    const sendCode = () => {
      if (!codeInput.value.trim()) return;
      api.loginCode(codeInput.value);
      codeInput.value = '';
      codeInput.placeholder = 'Code gesendet – warte auf Bestätigung…';
    };
    on('code', sendCode);
    codeInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCode(); });
  }

  function startLogin(mode) {
    auth.error = '';
    auth.login = { mode, url: null };
    renderAuth();
    api.login(mode);
  }

  function openAuth() {
    openPanel();
    auth.panelOpen = true;
    renderAuth();
    refreshAuth();
  }

  function onAuthEvent(ev) {
    if (ev.phase === 'url' && auth.login) auth.login.url = ev.url;
    if (ev.phase === 'done') {
      auth.login = null;
      if (ev.status) auth.status = ev.status;
      if (ev.ok) {
        auth.error = '';
        const repo = currentRepo();
        if (repo) append(repo, { kind: 'info', text: `Bei Claude angemeldet${ev.status?.email ? ` als ${ev.status.email}` : ''}. Du kannst deine Anfrage jetzt erneut senden.` });
        setTimeout(() => { auth.panelOpen = false; renderAuth(); }, 2500);
      } else if (!ev.cancelled) {
        auth.error = `Anmeldung nicht abgeschlossen.${ev.message ? `\n\n${ev.message}` : ''}`;
      }
    }
    renderAuth();
  }

  authBtn.addEventListener('click', () => {
    auth.panelOpen = !auth.panelOpen;
    renderAuth();
    if (auth.panelOpen) refreshAuth();
  });

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;

  // Minimal-Markdown: Codeblöcke, Inline-Code, fett, Zeilenumbrüche
  function md(text) {
    const parts = String(text).split(/```[^\n]*\n?/);
    return parts.map((part, i) => {
      if (i % 2 === 1) return `<pre class="c-code">${esc(part.replace(/\n$/, ''))}</pre>`;
      return esc(part)
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
        .replace(/^#{1,6} (.+)$/gm, '<b>$1</b>')
        .replace(/^[-*] /gm, '• ')
        .replace(/\n/g, '<br>');
    }).join('');
  }

  function toolSummary(name, input = {}) {
    const rel = (p) => {
      const repo = currentRepo();
      return repo && p?.startsWith(repo) ? p.slice(repo.length).replace(/^[\\/]/, '') : p;
    };
    switch (name) {
      case 'Bash': return { icon: '$', text: input.command, note: input.description };
      case 'Edit': return { icon: 'edit', text: rel(input.file_path), note: 'Datei bearbeiten' };
      case 'Write': return { icon: 'edit', text: rel(input.file_path), note: 'Datei schreiben' };
      case 'Read': return { icon: 'file', text: rel(input.file_path), note: 'Datei lesen' };
      case 'Glob': return { icon: 'search', text: input.pattern, note: 'Dateien suchen' };
      case 'Grep': return { icon: 'search', text: input.pattern, note: 'Text suchen' };
      default: return { icon: 'settings', text: name, note: '' };
    }
  }

  function permissionDetail(tool, input = {}) {
    if (tool === 'Edit') {
      return `<div class="c-diff"><pre class="c-del">${esc(input.old_string)}</pre><pre class="c-add">${esc(input.new_string)}</pre></div>`;
    }
    if (tool === 'Write') return `<pre class="c-code c-add">${esc(String(input.content || '').slice(0, 4000))}</pre>`;
    return '';
  }

  // ---------- Rendern ----------
  function entryEl(e) {
    const div = document.createElement('div');
    div.className = `chat-msg c-${e.kind}`;
    if (e.kind === 'user') div.innerHTML = `<div class="c-bubble">${esc(e.text)}</div>`;
    else if (e.kind === 'text') div.innerHTML = md(e.text);
    else if (e.kind === 'error') {
      div.innerHTML = `<b>Fehler:</b> ${md(e.message)}`;
      if (AUTH_ERROR.test(e.message)) {
        const b = document.createElement('button');
        b.className = 'btn primary c-auth-btn';
        b.textContent = 'Jetzt anmelden';
        b.addEventListener('click', () => openAuth());
        div.appendChild(b);
      }
    }
    else if (e.kind === 'info') div.textContent = e.text;
    else if (e.kind === 'tool') renderTool(div, e);
    else if (e.kind === 'question') renderQuestion(div, e);
    e.el = div;
    return div;
  }

  function renderTool(div, e) {
    const s = toolSummary(e.name, e.input);
    const p = e.permission;
    let status = '';
    if (p?.state === 'pending') status = '<span class="c-state wait">wartet auf Bestätigung</span>';
    else if (p?.state === 'denied') status = '<span class="c-state err">abgelehnt</span>';
    else if (p?.state === 'feedback') status = '<span class="c-state run">Rückfrage gesendet</span>';
    else if (e.output == null) status = '<span class="c-state run">läuft…</span>';
    else if (e.isError) status = '<span class="c-state err">Fehler</span>';
    div.classList.toggle('needs-ok', p?.state === 'pending');

    // Ein einziger Erklärkasten: kurze Beschreibung der KI, ersetzt durch die
    // ausführliche STE-Erklärung, sobald sie da ist.
    const x = e.explain;
    const desc = e.name === 'Bash' ? s.note : '';
    let explainHtml = '';
    if (EXPLAINABLE.has(e.name)) {
      let body = '';
      if (x?.state === 'done') body = md(x.text);
      else {
        if (desc) body += `<div>${esc(desc)}</div>`;
        if (x?.state === 'loading') body += '<div class="c-explain-more loading">Ausführliche Erklärung wird geladen…</div>';
        else if (x?.state === 'error') body += `<div class="c-explain-more err">Erklärung fehlgeschlagen: ${esc(x.text)} <button class="link-btn" data-act="explain">Nochmal</button></div>`;
        else body += '<button class="link-btn c-explain-more" data-act="explain">Ausführlich erklären</button>';
      }
      explainHtml = `<details class="c-explain" ${e.explainClosed ? '' : 'open'}><summary>${window.AppSettings?.language === 'en' ? 'Erklärung · ASD-STE100 (Englisch)' : 'Erklärung · einfaches Deutsch'}</summary><div class="c-explain-body">${body}</div></details>`;
    }
    const note = !EXPLAINABLE.has(e.name) || e.name !== 'Bash' ? s.note : '';

    let feedbackHtml = '';
    if (p?.state === 'pending' && e.fbOpen) {
      feedbackHtml = `
        <div class="c-feedback-form">
          <textarea class="input" rows="2" placeholder="Rückfrage oder Änderungswunsch, z. B. „Warum --merge und nicht --squash?“ oder „Nimm lieber --squash“ (Strg+Enter = senden)">${esc(e.fbDraft || '')}</textarea>
          <div class="c-actions">
            <button class="btn primary" data-act="fb-send">Senden</button>
            <button class="btn" data-act="fb-cancel">Abbrechen</button>
          </div>
          <div class="c-tool-note">Der Befehl wird dann nicht ausgeführt. Die KI antwortet und schlägt ihn bei Bedarf angepasst erneut vor.</div>
        </div>`;
    }
    const showOutput = e.output && p?.state !== 'denied' && p?.state !== 'feedback';

    div.innerHTML = `
      <div class="c-tool-head">
        <span class="c-tool-icon">${window.Icons.icon(s.icon) || esc(s.icon)}</span>
        <code class="c-tool-cmd">${esc(s.text)}</code>
        ${status}
      </div>
      ${note ? `<div class="c-tool-note">${esc(note)}</div>` : ''}
      ${explainHtml}
      ${p?.state === 'pending' ? `${permissionDetail(e.name, e.input)}
        <div class="c-actions">
          <button class="btn primary" data-act="approve">Ausführen</button>
          <button class="btn" data-act="deny">Ablehnen</button>
          <button class="btn${e.fbOpen ? ' active' : ''}" data-act="fb-toggle" title="Frage zum Befehl stellen oder eine Änderung wünschen">${window.Icons.icon('message')}Rückfrage / Ändern</button>
        </div>${feedbackHtml}` : ''}
      ${p?.state === 'feedback' ? `<div class="c-feedback">${window.Icons.icon('message')}${esc(e.feedback)}</div>` : ''}
      ${showOutput ? `<details class="c-out"${e.isError ? ' open' : ''}><summary>Ausgabe</summary><pre>${esc(e.output)}</pre></details>` : ''}`;

    const on = (act, fn) => div.querySelector(`[data-act="${act}"]`)?.addEventListener('click', fn);
    on('approve', () => answerPermission(e, true));
    on('deny', () => answerPermission(e, false));
    on('explain', () => explainTool(e));
    div.querySelector('details.c-explain')?.addEventListener('toggle', (ev) => { e.explainClosed = !ev.target.open; });
    on('fb-toggle', () => { e.fbOpen = !e.fbOpen; e.fbFocus = e.fbOpen; renderTool(div, e); });
    on('fb-cancel', () => { e.fbOpen = false; renderTool(div, e); });
    on('fb-send', () => sendFeedback(e));
    const ta = div.querySelector('.c-feedback-form textarea');
    if (ta) {
      ta.addEventListener('input', () => { e.fbDraft = ta.value; });
      ta.addEventListener('focus', () => { e.fbFocus = true; });
      ta.addEventListener('blur', () => { e.fbFocus = false; });
      ta.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && ev.ctrlKey) { ev.preventDefault(); sendFeedback(e); }
        if (ev.key === 'Escape') { ev.stopPropagation(); e.fbOpen = false; renderTool(div, e); }
      });
      // Neu-Rendern (z. B. wenn die Erklärung eintrifft) darf das Tippen nicht unterbrechen
      if (e.fbFocus) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
    }
  }

  async function sendFeedback(e) {
    const text = String(e.fbDraft || '').trim();
    if (!text || e.permission?.state !== 'pending') return;
    e.permission.state = 'feedback';
    e.feedback = text;
    e.fbOpen = false;
    e.fbFocus = false;
    renderTool(e.el, e);
    await api.respond(e.repo, e.permission.requestId, { approve: false, feedback: text });
  }

  // Lässt Claude den Befehl in einem eigenen, werkzeuglosen Aufruf erklären
  const EXPLAINABLE = new Set(['Bash', 'Edit', 'Write']);
  async function explainTool(e) {
    if (e.explain?.state === 'loading' || e.explain?.state === 'done') return;
    e.explain = { state: 'loading' };
    if (e.el) renderTool(e.el, e);
    try {
      e.explain = { state: 'done', text: await api.explain(e.repo, e.name, e.input) };
    } catch (err) {
      e.explain = { state: 'error', text: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') };
    }
    if (e.el) renderTool(e.el, e);
    if (e.repo === currentRepo()) scrollDown();
  }

  function renderQuestion(div, e) {
    const open = e.state === 'pending';
    e.picked = e.picked || {};
    div.innerHTML = e.questions.map((q, qi) => `
      <div class="c-q" data-qi="${qi}">
        ${q.header ? `<span class="badge">${esc(q.header)}</span>` : ''}
        <div class="c-q-text">${esc(q.question)}</div>
        <div class="c-q-opts">
          ${(q.options || []).map((o, oi) => `
            <button class="c-opt${(e.picked[qi] || []).includes(o.label) ? ' on' : ''}" data-oi="${oi}" ${open ? '' : 'disabled'} title="${esc(o.description || '')}">
              ${esc(o.label)}${o.description ? `<small>${esc(o.description)}</small>` : ''}
            </button>`).join('')}
        </div>
        ${open ? `<input class="input c-q-other" placeholder="Andere Antwort…" />` : ''}
      </div>`).join('') +
      (open ? `<div class="c-actions"><button class="btn primary" data-act="send">Antworten</button><button class="btn" data-act="skip">Überspringen</button></div>`
            : `<div class="c-tool-note">${e.state === 'answered' ? 'Beantwortet' : 'Nicht beantwortet'}</div>`);
    if (!open) return;
    div.querySelectorAll('.c-q').forEach((qEl) => {
      const qi = Number(qEl.dataset.qi);
      const q = e.questions[qi];
      qEl.querySelectorAll('.c-opt').forEach((b) => b.addEventListener('click', () => {
        const label = q.options[Number(b.dataset.oi)].label;
        const cur = e.picked[qi] || [];
        e.picked[qi] = q.multiSelect ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label];
        // Einfachauswahl bei nur einer Frage: sofort absenden
        if (!q.multiSelect && e.questions.length === 1) return sendAnswers(e, div);
        renderQuestion(div, e);
      }));
    });
    div.querySelector('[data-act="send"]').addEventListener('click', () => sendAnswers(e, div));
    div.querySelector('[data-act="skip"]').addEventListener('click', () => {
      e.state = 'skipped';
      api.respond(e.repo, e.requestId, {});
      renderQuestion(div, e);
    });
  }

  function sendAnswers(e, div) {
    const answers = {};
    e.questions.forEach((q, qi) => {
      const other = div.querySelector(`.c-q[data-qi="${qi}"] .c-q-other`)?.value.trim();
      const val = other || (e.picked[qi] || []).join(', ');
      if (val) answers[q.question] = val;
    });
    if (!Object.keys(answers).length) return;
    e.state = 'answered';
    api.respond(e.repo, e.requestId, { answers });
    renderQuestion(div, e);
  }

  async function answerPermission(e, approve) {
    e.permission.state = approve ? 'approved' : 'denied';
    renderTool(e.el, e);
    await api.respond(e.repo, e.permission.requestId, { approve });
  }

  function render() {
    const repo = currentRepo();
    els.repo.textContent = repo ? baseName(repo) : 'kein Repository';
    els.log.querySelectorAll('.chat-msg').forEach((n) => n.remove());
    const chat = repo ? chatOf(repo) : null;
    els.empty.classList.toggle('hidden', !!chat?.entries.length);
    if (chat) for (const e of chat.entries) els.log.appendChild(entryEl(e));
    els.auto.checked = !!chat?.auto;
    updateInput();
    scrollDown(true);
  }

  function append(repo, entry) {
    entry.repo = repo;
    const chat = chatOf(repo);
    chat.entries.push(entry);
    if (repo === currentRepo()) {
      els.empty.classList.add('hidden');
      els.log.appendChild(entryEl(entry));
      scrollDown();
    }
    return entry;
  }

  function scrollDown(force = false) {
    const nearBottom = els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 120;
    if (force || nearBottom) els.log.scrollTop = els.log.scrollHeight;
  }

  function updateInput() {
    const repo = currentRepo();
    const busy = repo && chatOf(repo).busy;
    els.input.disabled = !repo;
    els.input.placeholder = repo ? 'Befehl oder Aufgabe, z. B. „Lege Branch feature/x an und wechsle hinein“ (Enter = senden)' : 'Erst ein Repository wählen';
    els.send.textContent = busy ? '■ Stopp' : 'Senden';
    els.send.classList.toggle('stop', !!busy);
    els.send.disabled = !repo;
    els.toggle.classList.toggle('busy', [...chats.values()].some((c) => c.busy));
  }

  // ---------- Ereignisse vom Hauptprozess ----------
  const findTool = (repo, id) => chatOf(repo).entries.find((e) => e.kind === 'tool' && e.id === id);

  api.onEvent((ev) => {
    if (ev.type === 'auth') { onAuthEvent(ev); return; }
    const { repo } = ev;
    const chat = chatOf(repo);
    switch (ev.type) {
      case 'busy':
        chat.busy = true;
        break;
      case 'text':
        append(repo, { kind: 'text', text: ev.text });
        break;
      case 'tool':
        append(repo, { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, output: null });
        break;
      case 'toolResult': {
        const t = findTool(repo, ev.id);
        if (t) {
          t.output = ev.output || '(keine Ausgabe)';
          t.isError = ev.isError;
          if (t.el) renderTool(t.el, t);
          if (t.permission?.state === 'approved') window.App?.reload();
        }
        break;
      }
      case 'permission': {
        let t = ev.toolUseId && findTool(repo, ev.toolUseId);
        if (!t) t = append(repo, { kind: 'tool', id: ev.toolUseId, name: ev.tool, input: ev.input, output: null });
        t.permission = { requestId: ev.requestId, state: 'pending' };
        if (t.el) renderTool(t.el, t);
        // Vor der Bestätigung automatisch erklären lassen
        if (EXPLAINABLE.has(t.name)) explainTool(t);
        if (repo === currentRepo()) { openPanel(); scrollDown(true); }
        break;
      }
      case 'permissionClosed': {
        const t = chat.entries.find((e) => e.permission?.requestId === ev.requestId);
        if (t && t.permission.state === 'pending') { t.permission.state = 'denied'; if (t.el) renderTool(t.el, t); }
        const q = chat.entries.find((e) => e.kind === 'question' && e.requestId === ev.requestId);
        if (q && q.state === 'pending') { q.state = 'skipped'; if (q.el) renderQuestion(q.el, q); }
        break;
      }
      case 'question':
        append(repo, { kind: 'question', requestId: ev.requestId, questions: ev.questions, state: 'pending' });
        if (repo === currentRepo()) openPanel();
        break;
      case 'error':
        append(repo, { kind: 'error', message: ev.message });
        break;
      case 'done':
        chat.busy = false;
        if (ev.stopped) append(repo, { kind: 'info', text: 'Gestoppt.' });
        // Laufende Werkzeuge ohne Ergebnis abschließen
        for (const e of chat.entries) {
          if (e.kind === 'tool' && e.output == null) {
            e.output = ev.stopped ? '(abgebrochen)' : '(keine Ausgabe)';
            if (e.permission?.state === 'pending') e.permission.state = 'denied';
            if (e.el) renderTool(e.el, e);
          }
        }
        if (repo === currentRepo()) window.App?.reload();
        break;
      default:
        break;
    }
    updateInput();
  });

  // ---------- Eingabe ----------
  async function send(textArg) {
    const repo = currentRepo();
    if (!repo) return;
    const chat = chatOf(repo);
    if (chat.busy) { api.stop(repo); return; }
    const text = (textArg ?? els.input.value).trim();
    if (!text) return;
    els.input.value = '';
    autoGrow();
    append(repo, { kind: 'user', text });
    chat.busy = true;
    updateInput();
    try {
      await api.prompt(repo, text);
    } catch (err) {
      chat.busy = false;
      append(repo, { kind: 'error', message: String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
      updateInput();
    }
  }

  function autoGrow() {
    els.input.style.height = 'auto';
    els.input.style.height = Math.min(els.input.scrollHeight, 160) + 'px';
  }

  els.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); }
    if (e.key === 'Escape') closePanel();
  });
  els.input.addEventListener('input', autoGrow);
  els.send.addEventListener('click', () => send());

  els.empty.querySelectorAll('[data-prompt]').forEach((b) => b.addEventListener('click', () => {
    const p = b.dataset.prompt;
    if (p.endsWith('…')) { els.input.value = p.slice(0, -1); els.input.focus(); autoGrow(); } else send(p);
  }));

  els.reset.addEventListener('click', () => {
    const repo = currentRepo();
    if (!repo) return;
    api.reset(repo);
    const chat = chatOf(repo);
    chat.entries = [];
    chat.busy = false;
    render();
    els.input.focus();
  });

  els.auto.addEventListener('change', () => {
    const repo = currentRepo();
    if (!repo) { els.auto.checked = false; return; }
    if (els.auto.checked && !window.confirm('Alle Befehle der KI ohne Rückfrage ausführen (auch commit, push, reset, Dateiänderungen)?')) {
      els.auto.checked = false;
      return;
    }
    chatOf(repo).auto = els.auto.checked;
    api.setAutoApprove(repo, els.auto.checked);
  });

  // ---------- Panel ein-/ausblenden ----------
  function openPanel() {
    if (!els.panel.classList.contains('hidden')) return;
    els.panel.classList.remove('hidden');
    els.toggle.classList.add('active');
    localStorage.setItem('chatOpen', '1');
    render();
    window.dispatchEvent(new Event('resize'));
  }
  function closePanel() {
    els.panel.classList.add('hidden');
    els.toggle.classList.remove('active');
    localStorage.setItem('chatOpen', '0');
    window.dispatchEvent(new Event('resize'));
  }
  function togglePanel() {
    if (els.panel.classList.contains('hidden')) { openPanel(); els.input.focus(); } else closePanel();
  }

  els.toggle.addEventListener('click', togglePanel);
  els.close.addEventListener('click', closePanel);
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); togglePanel(); }
  });
  window.addEventListener('repo-changed', () => { if (!els.panel.classList.contains('hidden')) render(); else updateInput(); });

  if (localStorage.getItem('chatOpen') === '1') openPanel();
  else updateInput();
  refreshAuth();
})();
