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

  /** Branch samt lokalem bzw. Remote-Gegenstück. */
  const groupOf = (b) => App().branchGroups().find((g) => g.key === App().plainName(b))
    || { key: App().plainName(b), local: b.remote ? null : b, remotes: b.remote ? [b] : [] };

  // ---------- Kontextmenü ----------
  function menu(b, rect) {
    const isCurrent = !b.remote && b.name === head();
    const canDelete = !isCurrent || groupOf(b).remotes.length > 0;
    const items = [
      { act: 'checkout', icon: 'checkout', label: 'Auschecken', hide: b.remote || isCurrent },
      { act: 'new', icon: 'plus', label: 'Neuen Branch von hier…' },
      { act: 'pr', icon: 'pr', label: 'Pull Request erstellen…' },
      { act: 'color', icon: 'palette', label: 'Farbe ändern…' },
      { act: 'hide', icon: 'eyeOff', label: 'Ausblenden', disabled: isCurrent, title: isCurrent ? 'Der ausgecheckte Branch kann nicht ausgeblendet werden' : 'Lokal und Remote im Graph und in der Liste ausblenden' },
      { act: 'reset-color', icon: 'reset', label: 'Standardfarbe', hide: !window.AppSettings.branchColors[repo()]?.[App().colorKey(b.name)] },
      { sep: true },
      { act: 'delete', icon: 'trash', label: 'Branch löschen…', danger: true, disabled: !canDelete, title: canDelete ? '' : 'Der ausgecheckte Branch kann nicht gelöscht werden' },
    ].filter((x) => !x.hide);
    menuEl.innerHTML = `<div class="ctx-title" style="--bc:${App().branchColor(b.name)}">${esc(b.name)}</div>` + items.map((x) => (x.sep
      ? '<div class="ctx-sep"></div>'
      : `<button data-act="${x.act}" class="${x.danger ? 'danger' : ''}"${x.disabled ? ' disabled' : ''} title="${esc(x.title || '')}">${window.Icons.icon(x.icon)}${x.label}</button>`)).join('');
    menuEl.classList.remove('hidden');
    const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.min(rect.left, window.innerWidth - w - 8)}px`;
    menuEl.style.top = `${Math.min(rect.bottom + 2, window.innerHeight - h - 8)}px`;
    const on = (act, fn) => menuEl.querySelector(`[data-act="${act}"]`)?.addEventListener('click', () => { hideMenu(); fn(); });
    on('checkout', () => checkout(b));
    on('new', () => create({ start: b.name, startLabel: b.name }));
    on('pr', () => pullRequest(b));
    on('color', () => pickColor(b, rect));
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

  /** Löschen: Auswahl, ob lokal, auf dem Remote oder beides. Der ausgecheckte lokale Branch ist gesperrt. */
  function remove(b) {
    if (!b) return;
    const g = groupOf(b);
    const isCurrent = !!g.local && g.local.name === head();
    if (isCurrent && !g.remotes.length) return App().toast(`„${g.key}“ ist ausgecheckt. Wechsle zuerst auf einen anderen Branch.`, true);
    const only = !g.local && g.remotes.length === 1; // nur ein Ort: nichts auszuwählen
    openModal(`
      <h3>Branch löschen</h3>
      <p>Wo soll <span class="d-chip bchip" style="--bc:${App().branchColor(b.name)}">${window.Icons.icon(g.local ? 'branch' : 'cloud')}${esc(g.key)}</span> gelöscht werden?</p>
      ${g.local ? `<label class="m-check${isCurrent ? ' disabled' : ''}"><input type="checkbox" data-del="${esc(g.local.name)}"${isCurrent ? ' disabled' : ' checked'} /> Lokal${isCurrent ? ' (ausgecheckt, kann nicht gelöscht werden)' : ''}</label>` : ''}
      ${g.remotes.map((r) => `<label class="m-check"><input type="checkbox" data-del="${esc(r.name)}" data-remote="1"${only ? ' checked' : ''} /> Auf dem Server: <b>${esc(r.name)}</b></label>`).join('')}
      <p class="m-warn hidden" id="m-server">Der Branch wird auf dem Server (GitHub) gelöscht – für alle, die mit diesem Repository arbeiten.</p>
      <p class="muted">Commits, die in anderen Branches stecken, bleiben erhalten.</p>
      ${g.local && !isCurrent ? '<label class="m-check"><input type="checkbox" id="m-force" /> Lokal auch löschen, wenn noch nicht gemergt (Commits können verloren gehen)</label>' : ''}
      <div class="m-error"></div>
      <div class="m-actions"><button class="btn" data-close>Abbrechen</button><button class="btn primary danger" id="m-ok">Löschen</button></div>`);
    const boxes = [...modal.querySelectorAll('[data-del]')];
    const sync = () => {
      $('m-ok').disabled = !boxes.some((x) => x.checked);
      $('m-server').classList.toggle('hidden', !boxes.some((x) => x.checked && x.dataset.remote));
    };
    boxes.forEach((x) => x.addEventListener('change', sync));
    sync();
    $('m-ok').addEventListener('click', async (e) => {
      const gone = [];
      try {
        await run(e.currentTarget, 'Lösche…', async () => {
          // Lokal zuerst: Git prüft „gemergt“ auch gegen den Remote-Branch
          for (const x of boxes.filter((y) => y.checked)) {
            const remote = !!x.dataset.remote;
            await window.api.deleteBranch(repo(), { name: x.dataset.del, remote, force: !remote && $('m-force')?.checked });
            gone.push(remote ? x.dataset.del : 'lokal');
            x.checked = false;
            x.disabled = true;
          }
        });
        closeModal();
        App().toast(`Branch „${g.key}“ gelöscht (${gone.join(' + ')})`);
        App().reload();
      } catch (err) {
        const msg = App().cleanErr(err);
        if (/NOT_MERGED/.test(msg)) {
          modal.querySelector('.m-error').textContent = msg.replace('NOT_MERGED: ', '') + ' Setze den Haken „Lokal auch löschen, wenn noch nicht gemergt“, wenn du sicher bist.';
          $('m-force')?.closest('.m-check')?.classList.add('attention');
        }
        if (gone.length) {
          modal.querySelector('.m-error').textContent += ` Bereits gelöscht: ${gone.join(', ')}.`;
          App().reload();
        }
        sync();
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
      <div class="m-field">
        <div class="m-label-row"><label for="m-body">Beschreibung</label><span class="m-label-actions">
          <button type="button" class="link-btn hidden" id="m-ai-undo" title="Vorherigen Text wiederherstellen">Rückgängig</button>
          <button type="button" class="btn small" id="m-ai" title="Die KI vergleicht Quelle und Ziel und beschreibt die Änderungen. Dazu werden Commits und Diff an Claude gesendet.">${window.Icons.icon('sparkle')}<span>Mit KI beschreiben</span></button>
        </span></div>
        <textarea id="m-body" class="input" rows="9" placeholder="Was ändert dieser Pull Request?"></textarea>
      </div>
      <label class="m-check"><input type="checkbox" id="m-draft" /> Als Entwurf (Draft) erstellen</label>
      <label class="m-check" title="Die App prüft den Pull Request bei GitHub. Sobald er gemergt ist, löscht sie den Quell-Branch auf GitHub und – wenn er genau auf dem PR-Stand steht – auch lokal."><input type="checkbox" id="m-delete-after" ${localStorage.getItem('prDeleteAfter') === '0' ? '' : 'checked'} /> Quell-Branch nach dem Mergen löschen (GitHub und lokal)</label>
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

    const plain = (n) => { const x = branches().find((y) => y.name === n); return x ? App().plainName(x) : n; };
    const sameBranch = () => {
      const same = plain($('m-head').value) === plain($('m-base').value);
      if (same) modal.querySelector('.m-error').textContent = 'Quelle und Ziel müssen verschiedene Branches sein.';
      return same;
    };

    // Beschreibung von der KI schreiben lassen
    const aiBtn = $('m-ai'), undoBtn = $('m-ai-undo'), bodyEl = $('m-body');
    let previousBody = '';
    aiBtn.addEventListener('click', async () => {
      const errEl = modal.querySelector('.m-error');
      errEl.textContent = '';
      if (sameBranch()) return;
      const label = aiBtn.querySelector('span');
      // Solange die KI schreibt, dürfen sich Branches und Text nicht ändern
      const locked = [aiBtn, undoBtn, $('m-head'), $('m-base'), $('m-ok')];
      const lock = (on) => { locked.forEach((el) => { el.disabled = on; }); bodyEl.readOnly = on; };
      lock(true);
      label.textContent = 'Vergleiche Branches…';
      try {
        const text = await window.api.describePr(repo(), { head: $('m-head').value, base: $('m-base').value, title: $('m-title').value.trim() });
        previousBody = bodyEl.value;
        bodyEl.value = text;
        bodyEl.scrollTop = 0;
        undoBtn.classList.toggle('hidden', !previousBody.trim());
      } catch (e) {
        errEl.textContent = App().cleanErr(e);
      } finally {
        lock(false);
        label.textContent = bodyEl.value.trim() ? 'Neu beschreiben' : 'Mit KI beschreiben';
      }
    });
    undoBtn.addEventListener('click', () => {
      bodyEl.value = previousBody;
      undoBtn.classList.add('hidden');
    });

    $('m-ok').addEventListener('click', async (e) => {
      const h = $('m-head').value, bs = $('m-base').value;
      if (sameBranch()) return;
      try {
        const res = await run(e.currentTarget, 'Erstelle…', () => window.api.createPr(repo(), {
          head: h, base: bs, title: $('m-title').value.trim(), body: $('m-body').value, draft: $('m-draft').checked,
          deleteAfterMerge: $('m-delete-after').checked,
        }));
        localStorage.setItem('prDeleteAfter', $('m-delete-after').checked ? '1' : '0');
        openModal(`
          <h3>${res.created ? 'Pull Request erstellt' : res.existed ? 'Pull Request existiert schon' : 'Pull Request im Browser abschließen'}</h3>
          <p>${res.url ? `<a class="link" id="m-url">${esc(res.url)}</a>` : 'Fertig.'}</p>
          ${res.watching ? `<p class="muted small">Sobald der PR gemergt ist, löscht die App den Branch „${esc(App().plainName(branches().find((x) => x.name === h) || { name: h }))}“ (geprüft beim Öffnen des Repos, bei Fetch und alle 5 Minuten).</p>` : ''}
          <div class="m-actions">${res.url ? '<button class="btn" id="m-open">Auf GitHub öffnen</button>' : ''}<button class="btn primary" data-close>OK</button></div>`);
        const open = () => window.api.openExternal(res.url);
        $('m-open')?.addEventListener('click', open);
        $('m-url')?.addEventListener('click', open);
        App().reload();
      } catch { /* Fehler steht im Dialog */ }
    });
  }

  // ---------- Farbauswahl mit Bestätigen ----------
  const SWATCHES = ['#4f9dff', '#2dd4d4', '#3ecf8e', '#9bd34c', '#f2c94c', '#f2994a', '#ff6b6b', '#e15aa5', '#b48cff', '#7c83ff', '#c9a27e', '#8b93a7'];
  const pop = document.createElement('div');
  pop.className = 'color-pop hidden';
  document.body.appendChild(pop);
  const closePop = () => pop.classList.add('hidden');
  document.addEventListener('mousedown', (e) => {
    if (!pop.classList.contains('hidden') && !pop.contains(e.target) && !e.target.closest('[data-color-anchor]')) closePop();
  });

  /**
   * Kleiner Farbdialog: Vorschläge, freie Farbe, Hex-Feld, Vorschau.
   * Übernommen wird erst mit „Übernehmen“ (onApply(color) bzw. onApply(null) für Standard).
   */
  function colorPopover({ title, color, rect, hasCustom, onApply }) {
    const I = window.Icons.icon;
    let cur = color;
    pop.innerHTML = `
      <div class="cp-title">${esc(title)}</div>
      <div class="cp-preview"><span class="cp-old" style="background:${color}" title="Bisher"></span><span class="cp-new" title="Neu"></span><input class="input cp-hex" maxlength="7" spellcheck="false" /></div>
      <div class="cp-swatches">${SWATCHES.map((c) => `<button class="cp-sw" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('')}
        <label class="cp-sw cp-custom" title="Eigene Farbe wählen">${I('palette')}<input type="color" /></label></div>
      <div class="cp-actions">
        ${hasCustom ? `<button class="btn small" data-act="reset" title="Automatische Farbe verwenden">${I('reset')}Standard</button>` : '<span></span>'}
        <span class="cp-right"><button class="btn small" data-act="cancel">Abbrechen</button>
        <button class="btn small primary" data-act="ok">${I('check')}Übernehmen</button></span>
      </div>`;
    const hex = pop.querySelector('.cp-hex');
    const picker = pop.querySelector('input[type=color]');
    const set = (c, from) => {
      if (!/^#[0-9a-f]{6}$/i.test(c)) return;
      cur = c.toLowerCase();
      pop.querySelector('.cp-new').style.background = cur;
      if (from !== 'hex') hex.value = cur;
      if (from !== 'picker') picker.value = cur;
      pop.querySelectorAll('.cp-sw[data-c]').forEach((s) => s.classList.toggle('active', s.dataset.c === cur));
      pop.querySelector('[data-act=ok]').disabled = cur === color.toLowerCase() && hasCustom;
    };
    set(color);
    pop.querySelectorAll('.cp-sw[data-c]').forEach((s) => s.addEventListener('click', () => set(s.dataset.c)));
    picker.addEventListener('input', () => set(picker.value, 'picker'));
    hex.addEventListener('input', () => set(hex.value.startsWith('#') ? hex.value : '#' + hex.value, 'hex'));
    const done = (v) => { closePop(); onApply(v); };
    pop.querySelector('[data-act=ok]').addEventListener('click', () => done(cur));
    pop.querySelector('[data-act=cancel]').addEventListener('click', closePop);
    pop.querySelector('[data-act=reset]')?.addEventListener('click', () => done(null));
    pop.onkeydown = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); closePop(); }
      if (e.key === 'Enter') done(cur);
    };
    pop.classList.remove('hidden');
    const w = pop.offsetWidth, h = pop.offsetHeight;
    const r = rect || { left: window.innerWidth / 2 - w / 2, bottom: window.innerHeight / 2 - h / 2 };
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`;
    pop.style.top = `${Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8))}px`;
    hex.focus();
    hex.select();
  }

  function rgbToHex(rgb) {
    const m = /(\d+),\s*(\d+),\s*(\d+)/.exec(rgb);
    return m ? '#' + m.slice(1, 4).map((x) => Number(x).toString(16).padStart(2, '0')).join('') : '#8b93a7';
  }

  /** Farbe eines Branches (auch gelöschter) ändern. */
  function pickColor(b, rect) {
    if (!b) return;
    const key = b.deleted ? b.name : App().colorKey(b.name);
    colorPopover({
      title: `Farbe für ${key}`,
      color: App().branchColor(b.name),
      rect,
      hasCustom: !!window.AppSettings.branchColors[repo()]?.[key],
      onApply: (c) => App().setBranchColor(b.name, c),
    });
  }

  /** Liste der PRs, deren Branch nach dem Mergen gelöscht wird (in den Einstellungen). */
  async function renderPrWatch(r) {
    const box = $('s-prwatch');
    if (!box) return;
    const list = await window.api.prWatchList(r).catch(() => []);
    if (!$('s-prwatch')) return;
    box.innerHTML = list.length
      ? `<div class="s-colors">${list.map((w) => `<div class="s-color-row">
          <span class="s-name" title="${esc(w.url)}">${window.Icons.icon('pr')}${esc(w.branch)} <span class="muted small">· PR #${esc(w.url.split('/').pop())}${w.local ? ' · auch lokal' : ''}</span></span>
          <button class="link-btn" data-unwatch="${esc(w.url)}">Nicht löschen</button></div>`).join('')}</div>
         <button class="btn small" id="s-prwatch-check">${window.Icons.icon('refresh')}Jetzt prüfen</button>`
      : '<p class="muted small">Keine. Beim Erstellen eines Pull Requests lässt sich „Quell-Branch nach dem Mergen löschen“ wählen.</p>';
    box.querySelectorAll('[data-unwatch]').forEach((b) => b.addEventListener('click', async () => {
      await window.api.unwatchPr(r, b.dataset.unwatch);
      renderPrWatch(r);
    }));
    $('s-prwatch-check')?.addEventListener('click', async () => {
      await App().checkPrWatch(true);
      renderPrWatch(r);
    });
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
    for (const d of App().getDeleted?.().values() || []) if (!keys.has(d.name)) keys.set(d.name, d);
    for (const k of Object.keys(custom)) if (!keys.has(k)) keys.set(k, null);
    const rows = [...keys.entries()].sort((a, b) => a[0].localeCompare(b[0], 'de')).map(([k, b]) => {
      const color = custom[k] || (b ? App().branchColor(b.name) : '#8b93a7');
      return `<div class="s-color-row">
        <button class="s-swatch" style="background:${color}" data-key="${esc(k)}" data-color-anchor title="Farbe ändern"></button>
        <span class="s-name${b?.deleted ? ' s-deleted' : ''}">${esc(k)}${b?.deleted ? ' <span class="badge gone">gelöscht</span>' : b ? '' : ' <span class="badge gone">nicht vorhanden</span>'}</span>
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
        <div class="d-section-title">Nach dem Mergen löschen</div>
        <div id="s-prwatch"><p class="muted small">Lade…</p></div>
      </div>` : ''}
      ${r ? `<div class="s-section">
        <div class="d-section-title">Ausgeblendete Branches</div>
        ${(data?.hiddenKeys || []).length
          ? `<div class="s-colors">${data.hiddenKeys.map((k) => `<div class="s-color-row"><span class="s-name">${window.Icons.icon('eyeOff')}${esc(k)}</span><button class="link-btn" data-unhide="${esc(k)}">Einblenden</button></div>`).join('')}</div>
             <button class="btn small" id="s-unhide-all">Alle einblenden</button>`
          : '<p class="muted small">Keine. Ausblenden geht über die Aktionen am Branch in der Seitenleiste.</p>'}
      </div>` : ''}
      <div class="m-actions"><button class="btn primary" data-close>Fertig</button></div>`, { wide: true });

    if (r) renderPrWatch(r);
    $('s-lang').addEventListener('change', async (e) => {
      window.AppSettings.language = await window.api.setLanguage(e.target.value);
      App().toast(window.AppSettings.language === 'en' ? 'KI antwortet jetzt auf Englisch (STE100)' : 'KI antwortet jetzt auf Deutsch');
    });
    modal.querySelectorAll('.s-swatch[data-key]').forEach((sw) => sw.addEventListener('click', () => {
      const k = sw.dataset.key;
      colorPopover({
        title: `Farbe für ${k}`,
        color: custom[k] || sw.style.backgroundColor && rgbToHex(sw.style.backgroundColor),
        rect: sw.getBoundingClientRect(),
        hasCustom: !!custom[k],
        onApply: async (c) => { await App().setBranchColor(k, c); openSettings(); },
      });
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

  window.Branches = { menu, create, remove, pullRequest, pickColor, colorPopover, openSettings, checkout };
})();
