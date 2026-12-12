'use strict';

// Branch-Aktionen (erstellen, löschen, Pull Request, Farbe) und Einstellungen.
(() => {
  const $ = (id) => document.getElementById(id);
  const App = () => window.App;
  const esc = (s) => App().esc(s);
  const backdrop = $('modal-backdrop');
  const modal = $('modal');
  const menuEl = $('ctx-menu');

  // ---------- Modal ----------
  let onModalKey = null;
  function openModal(html, { wide = false } = {}) {
    modal.className = 'modal' + (wide ? ' wide' : '');
    modal.innerHTML = html;
    backdrop.classList.remove('hidden');
    const first = modal.querySelector('input:not([type=checkbox]):not([type=color]), select, textarea');
    setTimeout(() => (first || modal.querySelector('.btn.primary'))?.focus(), 0);
    onModalKey = (e) => {
      if (e.key === 'Escape') closeModal();
      if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') {
        e.preventDefault();
        modal.querySelector('.btn.primary:not([disabled])')?.click();
      }
    };
    modal.addEventListener('keydown', onModalKey);
    modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', closeModal));
    return modal;
  }

  function closeModal() {
    backdrop.classList.add('hidden');
    modal.removeEventListener('keydown', onModalKey);
    modal.innerHTML = '';
  }
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) closeModal(); });

  /** Knopf sperren, Aktion ausführen, Fehler im Dialog zeigen. */
  async function run(btn, label, fn) {
    const err = modal.querySelector('.m-error');
    if (err) err.textContent = '';
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = label;
    try {
      return await fn();
    } catch (e) {
      if (err) err.textContent = App().cleanErr(e);
      throw e;
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  }

  const branches = () => App().getData()?.branches || [];
  const head = () => App().getData()?.head;
  const repo = () => App().getRepo();

  function branchOptions(selected, { filter } = {}) {
    const list = branches().filter((b) => !filter || filter(b));
    const local = list.filter((b) => !b.remote);
    const remote = list.filter((b) => b.remote);
    const opt = (b) => `<option value="${esc(b.name)}"${b.name === selected ? ' selected' : ''}>${esc(b.name)}</option>`;
    return `${local.length ? `<optgroup label="Lokal">${local.map(opt).join('')}</optgroup>` : ''}${remote.length ? `<optgroup label="Remote">${remote.map(opt).join('')}</optgroup>` : ''}`;
  }

  function mainBranch() {
    const list = branches();
    const forks = App().getForks();
    return list.find((b) => !b.remote && ['main', 'master', 'trunk'].includes(b.name))
      || list.find((b) => b.remote && /\/(main|master|trunk)$/.test(b.name))
      || list.find((b) => forks.get(b.name)?.root);
  }

  // ---------- Kontextmenü ----------
  function menu(b, rect) {
    const isCurrent = !b.remote && b.name === head();
    const items = [
      { act: 'checkout', label: '⎇ Auschecken', hide: b.remote || isCurrent },
      { act: 'new', label: '＋ Neuen Branch von hier…' },
      { act: 'pr', label: '⇄ Pull Request erstellen…' },
      { act: 'color', label: '🎨 Farbe ändern…' },
      { act: 'hide', label: '🙈 Ausblenden', disabled: isCurrent, title: isCurrent ? 'Der ausgecheckte Branch kann nicht ausgeblendet werden' : 'Lokal und Remote im Graph und in der Liste ausblenden' },
      { act: 'reset-color', label: '↺ Standardfarbe', hide: !window.AppSettings.branchColors[repo()]?.[App().colorKey(b.name)] },
      { sep: true },
      { act: 'delete', label: b.remote ? '🗑 Remote-Branch löschen…' : '🗑 Branch löschen…', danger: true, disabled: isCurrent, title: isCurrent ? 'Der ausgecheckte Branch kann nicht gelöscht werden' : '' },
    ].filter((x) => !x.hide);
    menuEl.innerHTML = `<div class="ctx-title" style="--bc:${App().branchColor(b.name)}">${esc(b.name)}</div>` + items.map((x) => (x.sep
      ? '<div class="ctx-sep"></div>'
      : `<button data-act="${x.act}" class="${x.danger ? 'danger' : ''}"${x.disabled ? ' disabled' : ''} title="${esc(x.title || '')}">${x.label}</button>`)).join('');
    menuEl.classList.remove('hidden');
    const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.min(rect.left, window.innerWidth - w - 8)}px`;
    menuEl.style.top = `${Math.min(rect.bottom + 2, window.innerHeight - h - 8)}px`;
    const on = (act, fn) => menuEl.querySelector(`[data-act="${act}"]`)?.addEventListener('click', () => { hideMenu(); fn(); });
    on('checkout', () => checkout(b));
    on('new', () => create({ start: b.name, startLabel: b.name }));
    on('pr', () => pullRequest(b));
    on('color', () => pickColor(b));
    on('reset-color', () => App().setBranchColor(b.name, null));
    on('hide', () => App().setBranchHidden(b.name, true));
    on('delete', () => remove(b));
  }
  const hideMenu = () => menuEl.classList.add('hidden');
  document.addEventListener('mousedown', (e) => { if (!menuEl.contains(e.target)) hideMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideMenu(); });
  window.addEventListener('blur', hideMenu);

  // ---------- Aktionen ----------
  async function checkout(b) {
    try {
      await window.api.checkoutBranch(repo(), b.name);
      App().toast(`Ausgecheckt: ${b.name}`);
      App().reload();
    } catch (e) {
      App().toast(App().cleanErr(e), true);
    }
  }

  function create({ start, startLabel } = {}) {
    if (!repo()) return App().toast('Wähle zuerst ein Repository.');
    const sel = App().getSelectedCommit();
    start = start || head() || sel?.hash || 'HEAD';
    startLabel = startLabel || start;
    const isHash = /^[0-9a-f]{40}$/i.test(start);
    openModal(`
      <h3>Neuen Branch erstellen</h3>
      <label class="m-field"><span>Name</span><input id="m-name" class="input" placeholder="z. B. feature/neue-idee" autocomplete="off" spellcheck="false" /></label>
      <label class="m-field"><span>Startpunkt</span>
        <select id="m-start" class="input select">
          ${isHash ? `<option value="${esc(start)}" selected>Commit ${esc(startLabel)}</option>` : ''}
          ${branchOptions(isHash ? null : start)}
        </select>
      </label>
      <label class="m-check"><input type="checkbox" id="m-checkout" checked /> Danach direkt auf den neuen Branch wechseln</label>
      <label class="m-check"><input type="checkbox" id="m-push" /> Auf GitHub (origin) veröffentlichen</label>
      <div class="m-error"></div>
      <div class="m-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary" id="m-ok">Branch erstellen</button></div>`);
    $('m-ok').addEventListener('click', async (e) => {
      const name = $('m-name').value.trim();
      if (!name) { modal.querySelector('.m-error').textContent = 'Bitte einen Namen eingeben.'; return; }
      try {
        const res = await run(e.currentTarget, 'Erstelle…', () => window.api.createBranch(repo(), {
          name, start: $('m-start').value, checkout: $('m-checkout').checked, push: $('m-push').checked,
        }));
        closeModal();
        App().toast(`Branch „${res.name}“ erstellt${res.checkedOut ? ' und ausgecheckt' : ''}${res.pushed ? ' · gepusht' : ''}`);
        App().reload();
      } catch { /* Fehler steht im Dialog */ }
    });
  }

  function remove(b) {
    if (!b) return;
    const all = branches();
    const plain = App().plainName(b);
    const upstream = !b.remote && b.upstream && all.find((x) => x.name === b.upstream);
    const isCurrent = !b.remote && b.name === head();
    if (isCurrent) return App().toast(`„${b.name}“ ist ausgecheckt. Wechsle zuerst auf einen anderen Branch.`, true);
    openModal(`
      <h3>Branch löschen</h3>
      <p>Soll <span class="d-chip bchip" style="--bc:${App().branchColor(b.name)}">${b.remote ? '☁' : '⎇'} ${esc(b.name)}</span> gelöscht werden?</p>
      ${b.remote
        ? `<p class="m-warn">Der Branch wird auf dem Server (GitHub) gelöscht – für alle, die mit diesem Repository arbeiten. Commits, die in anderen Branches stecken, bleiben dort erhalten.</p>`
        : `<p class="muted">Nur der lokale Branch wird gelöscht. Commits, die in anderen Branches stecken, bleiben erhalten.</p>
           ${upstream ? `<label class="m-check"><input type="checkbox" id="m-remote" /> Auch den Remote-Branch <b>${esc(upstream.name)}</b> auf GitHub löschen</label>` : ''}
           <label class="m-check"><input type="checkbox" id="m-force" /> Auch löschen, wenn noch nicht gemergt (Commits können verloren gehen)</label>`}
      <div class="m-error"></div>
      <div class="m-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary danger" id="m-ok">Löschen</button></div>`);
    $('m-ok').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      try {
        await run(btn, 'Lösche…', async () => {
          if (b.remote) {
            await window.api.deleteBranch(repo(), { name: b.name, remote: true });
          } else {
            await window.api.deleteBranch(repo(), { name: b.name, force: $('m-force')?.checked });
            if ($('m-remote')?.checked) await window.api.deleteBranch(repo(), { name: upstream.name, remote: true });
          }
        });
        closeModal();
        App().toast(`Branch „${plain}“ gelöscht`);
        App().reload();
      } catch (err) {
        const msg = App().cleanErr(err);
        if (/NOT_MERGED/.test(msg)) {
          modal.querySelector('.m-error').textContent = msg.replace('NOT_MERGED: ', '') + ' Setze den Haken „Auch löschen, wenn noch nicht gemergt“, wenn du sicher bist.';
          $('m-force')?.closest('.m-check')?.classList.add('attention');
        }
      }
    });
  }

  async function pullRequest(b) {
    if (!repo()) return App().toast('Wähle zuerst ein Repository.');
    const data = App().getData();
    const headName = b?.name || (data.head !== 'HEAD' ? data.head : '');
    const forks = App().getForks();
    const fork = headName && forks.get(headName);
    const main = mainBranch();
    // Ziel: Herkunft des Branches, sonst Hauptbranch (bevorzugt lokaler Name)
    let base = fork?.from || main?.name || '';
    const baseObj = branches().find((x) => x.name === base);
    if (baseObj?.remote) {
      const local = branches().find((x) => !x.remote && App().plainName(x) === App().plainName(baseObj));
      if (local) base = local.name;
    }
    const headObj = branches().find((x) => x.name === headName);
    const lastSubject = headObj && data.commits.find((c) => c.hash === headObj.hash)?.subject;
    openModal(`
      <h3>Pull Request erstellen</h3>
      <div class="m-row">
        <label class="m-field"><span>Von (Quelle)</span><select id="m-head" class="input select">${branchOptions(headName)}</select></label>
        <span class="m-arrow">→</span>
        <label class="m-field"><span>Nach (Ziel)</span><select id="m-base" class="input select">${branchOptions(base)}</select></label>
      </div>
      <label class="m-field"><span>Titel</span><input id="m-title" class="input" value="${esc(lastSubject || headName)}" /></label>
      <label class="m-field"><span>Beschreibung</span><textarea id="m-body" class="input" rows="5" placeholder="Was ändert dieser Pull Request?"></textarea></label>
      <label class="m-check"><input type="checkbox" id="m-draft" /> Als Entwurf (Draft) erstellen</label>
      <p class="muted small" id="m-pr-info">Prüfe GitHub-Verbindung…</p>
      <div class="m-error"></div>
      <div class="m-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary" id="m-ok">Pull Request erstellen</button></div>`, { wide: true });

    window.api.prInfo(repo()).then((info) => {
      const el = $('m-pr-info');
      if (!el) return;
      if (!info.remote) el.textContent = 'Kein Remote vorhanden – ein Pull Request ist nicht möglich.';
      else if (!info.web) el.textContent = `Remote „${info.remote}“ ist kein GitHub-Repository – Pull Requests werden nur für GitHub unterstützt.`;
      else if (info.gh) el.textContent = `Lokale Branches werden vorher gepusht. Der PR wird mit der GitHub CLI auf ${info.web.replace('https://', '')} angelegt.`;
      else el.textContent = 'GitHub CLI (gh) nicht gefunden – die PR-Seite öffnet sich im Browser, dort abschließen.';
    }).catch(() => {});

    $('m-ok').addEventListener('click', async (e) => {
      const h = $('m-head').value, bs = $('m-base').value;
      const plain = (n) => { const x = branches().find((y) => y.name === n); return x ? App().plainName(x) : n; };
      if (plain(h) === plain(bs)) { modal.querySelector('.m-error').textContent = 'Quelle und Ziel müssen verschiedene Branches sein.'; return; }
      try {
        const res = await run(e.currentTarget, 'Erstelle…', () => window.api.createPr(repo(), {
          head: h, base: bs, title: $('m-title').value.trim(), body: $('m-body').value, draft: $('m-draft').checked,
        }));
        openModal(`
          <h3>${res.created ? 'Pull Request erstellt' : res.existed ? 'Pull Request existiert schon' : 'Pull Request im Browser abschließen'}</h3>
          <p>${res.url ? `<a class="link" id="m-url">${esc(res.url)}</a>` : 'Fertig.'}</p>
          <div class="m-actions">${res.url ? '<button class="btn" id="m-open">Auf GitHub öffnen</button>' : ''}<button class="btn primary" data-close>OK</button></div>`);
        const open = () => window.api.openExternal(res.url);
        $('m-open')?.addEventListener('click', open);
        $('m-url')?.addEventListener('click', open);
        App().reload();
      } catch { /* Fehler steht im Dialog */ }
    });
  }

  function pickColor(b) {
    if (!b) return;
    const input = document.createElement('input');
    input.type = 'color';
    input.value = App().branchColor(b.name);
    input.style.cssText = 'position:fixed;left:-100px;top:0;opacity:0';
    document.body.appendChild(input);
    input.addEventListener('change', () => App().setBranchColor(b.name, input.value));
    input.addEventListener('blur', () => setTimeout(() => input.remove(), 500));
    input.click();
  }

  // ---------- Einstellungen ----------
  function openSettings() {
    const r = repo();
    const data = App().getData();
    const custom = (r && window.AppSettings.branchColors[r]) || {};
    // Ein Eintrag je Branchname (lokal + Remote zusammengefasst)
    const keys = new Map();
    for (const b of data?.branches || []) {
      const k = App().plainName(b);
      if (!keys.has(k) || !b.remote) keys.set(k, b);
    }
    for (const k of Object.keys(custom)) if (!keys.has(k)) keys.set(k, null);
    const rows = [...keys.entries()].sort((a, b) => a[0].localeCompare(b[0], 'de')).map(([k, b]) => {
      const color = custom[k] || (b ? App().branchColor(b.name) : '#8b93a7');
      return `<div class="s-color-row">
        <label class="s-swatch" style="background:${color}"><input type="color" data-key="${esc(k)}" value="${esc(color)}" /></label>
        <span class="s-name">${esc(k)}${b ? '' : ' <span class="badge gone">nicht vorhanden</span>'}</span>
        ${custom[k] ? `<button class="link-btn" data-reset="${esc(k)}">Standard</button>` : '<span class="muted small">automatisch</span>'}
      </div>`;
    }).join('');
    openModal(`
      <h3>Einstellungen</h3>
      <div class="s-section">
        <div class="d-section-title">Sprache der KI</div>
        <label class="m-field"><span>Antworten und Befehls-Erklärungen</span>
          <select id="s-lang" class="input select">
            <option value="de"${window.AppSettings.language !== 'en' ? ' selected' : ''}>Deutsch (einfache technische Sprache)</option>
            <option value="en"${window.AppSettings.language === 'en' ? ' selected' : ''}>Englisch (ASD-STE100)</option>
          </select>
        </label>
        <p class="muted small">Gilt ab der nächsten Nachricht an den KI-Assistenten; der Chatverlauf bleibt erhalten.</p>
      </div>
      <div class="s-section">
        <div class="d-section-title">Branch-Farben ${r ? `<span class="muted">· ${esc(data?.name || '')}</span>` : ''}</div>
        ${r ? `<p class="muted small">Klick auf ein Farbfeld ändert die Farbe. Lokaler Branch und sein Remote-Gegenstück (origin/…) teilen sich eine Farbe.</p>
        <div class="s-colors">${rows || '<p class="muted">Keine Branches.</p>'}</div>
        ${Object.keys(custom).length ? '<button class="btn small" id="s-reset-all">Alle Farben zurücksetzen</button>' : ''}` : '<p class="muted">Wähle ein Repository, um Branch-Farben festzulegen.</p>'}
      </div>
      ${r ? `<div class="s-section">
        <div class="d-section-title">Ausgeblendete Branches</div>
        ${(data?.hiddenKeys || []).length
          ? `<div class="s-colors">${data.hiddenKeys.map((k) => `<div class="s-color-row"><span class="s-name">🙈 ${esc(k)}</span><button class="link-btn" data-unhide="${esc(k)}">Einblenden</button></div>`).join('')}</div>
             <button class="btn small" id="s-unhide-all">Alle einblenden</button>`
          : '<p class="muted small">Keine. Ausblenden geht über die Aktionen am Branch in der Seitenleiste.</p>'}
      </div>` : ''}
      <div class="m-actions"><button class="btn primary" data-close>Fertig</button></div>`, { wide: true });

    $('s-lang').addEventListener('change', async (e) => {
      window.AppSettings.language = await window.api.setLanguage(e.target.value);
      App().toast(window.AppSettings.language === 'en' ? 'KI antwortet jetzt auf Englisch (STE100)' : 'KI antwortet jetzt auf Deutsch');
    });
    modal.querySelectorAll('input[type=color][data-key]').forEach((inp) => inp.addEventListener('change', async () => {
      await App().setBranchColor(inp.dataset.key, inp.value);
      openSettings();
    }));
    modal.querySelectorAll('[data-reset]').forEach((btn) => btn.addEventListener('click', async () => {
      await App().setBranchColor(btn.dataset.reset, null);
      openSettings();
    }));
    modal.querySelectorAll('[data-unhide]').forEach((btn) => btn.addEventListener('click', async () => {
      await App().setBranchHidden(btn.dataset.unhide, false);
      openSettings();
    }));
    $('s-unhide-all')?.addEventListener('click', async () => {
      await App().setBranchHidden(null, false);
      openSettings();
    });
    $('s-reset-all')?.addEventListener('click', async () => {
      window.AppSettings.branchColors[r] = await window.api.setBranchColor(r, null, null);
      App().applyColors();
      openSettings();
    });
  }

  $('btn-settings').addEventListener('click', openSettings);
  $('btn-new-branch').addEventListener('click', () => create());
  $('btn-new-pr').addEventListener('click', () => {
    const d = App().getData();
    const b = d && d.branches.find((x) => !x.remote && x.name === d.head);
    pullRequest(b || null);
  });

  window.Branches = { menu, create, remove, pullRequest, pickColor, openSettings, checkout };
})();
