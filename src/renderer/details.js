'use strict';

/*
 * Detailpanel eines Commits.
 *
 * Aufbau (für jeden Commit gleich):
 *   Kopf       – was ist es, von wem, wann, auf welchem Branch (immer sichtbar)
 *   Übersicht  – Nachricht und Umfeld: was kam danach, was davor
 *   Dateien    – geänderte Dateien, aufklappbar mit Diff
 *   Branches   – je Branch eine Zeile: zeigt hierauf / zweigt hier ab / enthält den Commit
 *   Vergleich  – gegen einen anderen Branch
 *   Historie   – alle Commits davor
 * Jede Angabe steht nur an einer Stelle; Branches sehen überall aus wie im Graph (ctx.chip).
 */
window.CommitDetails = function createDetails(ctx) {
  const {
    state, els, $, I, chip, esc, short, relTime, dtf, branchColor, forksAt, plainName, parseMergeSubject,
    jumpToCommit, focusBranch, toast, cleanErr, renderVisible,
  } = ctx;
  const TABS = ['overview', 'files', 'branches', 'compare', 'history'];
  const MAX_FILES = 500;
  const MAX_BRANCHES = 100;
  const NEUTRAL = '#8b93a7';

  let token = 0;
  let current = null; // gezeigter Commit
  let files = []; // Dateien des gezeigten Commits
  let compareFor = null; // Commit, für den der Vergleich schon eingehängt ist
  let tab = TABS.includes(localStorage.getItem('detailsTab')) ? localStorage.getItem('detailsTab') : 'overview';

  const count = (n, one, many) => `${n.toLocaleString('de-DE')} ${n === 1 ? one : many}`;
  const commits = (n) => count(n, 'Commit', 'Commits');
  const hashLink = (h) => `<a class="link mono" data-hash="${esc(h)}">${short(h)}</a>`;
  const section = (title, n) => `<h4 class="d-section-title">${title}${n == null ? '' : ` <span class="d-count">${n}</span>`}</h4>`;
  const empty = (text) => `<p class="d-empty">${text}</p>`;

  /** Alle geladenen Vorfahren inkl. des Commits selbst (auch im Graph ausgeblendete). */
  function ancestorsOf(tip) {
    const seen = new Set();
    const stack = [tip];
    while (stack.length) {
      const h = stack.pop();
      const c = state.allByHash.get(h);
      if (!c || seen.has(h)) continue;
      seen.add(h);
      stack.push(...c.parents);
    }
    return seen;
  }

  /** Wie weit liegt der Commit unter der Spitze des Branches (über erste Eltern)? */
  function depthBelowTip(tipHash, hash) {
    let h = tipHash;
    for (let n = 0; h && n < 20000; n++) {
      if (h === hash) return n;
      h = state.allByHash.get(h)?.parents[0];
    }
    return null;
  }

  /** Vorhandener Branch zu einem Namen aus Merge-Nachricht oder Zuordnung (lokal vor remote). */
  function findBranch(name) {
    const all = state.data.branches;
    return all.find((b) => b.name === name)
      || all.find((b) => !b.remote && plainName(b) === name)
      || all.find((b) => plainName(b) === name);
  }

  // ---------- Kopf ----------
  function renderHead(c) {
    const own = state.owner.get(c.hash);
    const kind = c.parents.length > 1 ? 'Merge' : c.parents.length ? 'Commit' : 'Erster Commit';
    els.details.style.setProperty('--bc', own ? branchColor(own.name) : NEUTRAL);
    $('d-kind').textContent = kind;
    $('d-hash').innerHTML = `<span>${esc(c.hash)}</span>${I('copy')}`;
    $('d-subject').textContent = c.subject;
    $('d-meta').innerHTML = `<span title="${esc(c.email)}">${esc(c.author)}</span><span>${esc(dtf.format(c.time))}</span><span>${esc(relTime(c.time))}</span>`;

    let where = '';
    if (!own) where = 'gehört zu keinem erkennbaren Branch';
    else if (own.deleted) where = own.merge ? `gelöscht, ${own.pr ? `über PR #${esc(own.pr)} ` : ''}gemergt in ${hashLink(own.merge)}` : 'gelöscht';
    else {
      const b = findBranch(own.name);
      const depth = b ? depthBelowTip(b.hash, c.hash) : null;
      where = depth === 0 ? 'neuester Commit' : depth != null ? `${commits(depth)} unter der Spitze` : 'über einen Merge enthalten';
    }
    const tags = c.refs.filter((r) => r.type === 'tag').map((r) => chip(r.name, { kind: 'tag' })).join('');
    $('d-where').innerHTML = `${own ? chip(own.name, { deleted: own.deleted }) : ''}<span class="d-pos">${where}</span>${tags}`;
  }

  // ---------- Übersicht: Umfeld ----------
  /** Zeile im Umfeld – gleicher Aufbau wie in der Historie. */
  function relRow({ hash, name, deleted, role, n }) {
    const x = state.allByHash.get(hash);
    const color = name ? branchColor(name) : NEUTRAL;
    return `<div class="h-item" data-hash="${esc(hash)}" style="--bc:${color}" title="${esc(x ? x.subject : 'Nicht geladen')}\n${esc(hash)}">
      <span class="h-dot${x?.parents.length > 1 ? ' merge' : ''}"></span>
      <span class="h-main">
        <span class="h-line">${name ? chip(name, { deleted }) : ''}<span class="h-role">${role}</span>${n == null ? '' : `<span class="h-n">${n}</span>`}</span>
        <span class="h-meta"><span class="mono">${short(hash)}</span> · ${x ? esc(x.subject) : 'nicht geladen – Limit erhöhen'}</span>
      </span></div>`;
  }

  /** Was baut auf diesem Commit auf? Je Branch eine Zeile. */
  function childRows(c) {
    const own = state.owner.get(c.hash);
    const keyOf = (name) => { const b = name && findBranch(name); return b ? plainName(b) : name; };
    const ownKey = keyOf(own?.name);
    const base = ancestorsOf(c.hash);
    const byKey = new Map();
    for (const k of state.allByHash.values()) {
      const at = k.parents.indexOf(c.hash);
      if (at < 0) continue;
      const o = state.owner.get(k.hash);
      const merged = at > 0;
      const key = `${merged ? 'm' : 'c'}:${keyOf(o?.name) || k.hash}`;
      if (byKey.has(key)) continue;
      const pr = merged && parseMergeSubject(k.subject)?.pr;
      const goesOn = !merged && !!ownKey && keyOf(o?.name) === ownKey;
      let n = null;
      if (!merged) {
        const b = o?.name && !o.deleted ? findBranch(o.name) : null;
        const tip = b?.hash || state.deleted.get(o?.name)?.hash || k.hash;
        let added = 0;
        for (const h of ancestorsOf(tip)) if (!base.has(h)) added++;
        n = commits(added);
      }
      byKey.set(key, {
        sort: goesOn ? 0 : merged ? 2 : 1,
        html: relRow({
          hash: k.hash, name: o?.name, deleted: o?.deleted, n,
          role: merged ? `hierhin gemergt${pr ? ` über PR #${esc(pr)}` : ''}` : goesOn ? 'führt fort' : 'zweigt hier ab',
        }),
      });
    }
    return [...byKey.values()].sort((a, b) => a.sort - b.sort).map((x) => x.html);
  }

  /** Worauf baut dieser Commit auf? Bei Merges: Ziel zuerst, dann die Quellen. */
  function parentRows(c) {
    const info = c.parents.length > 1 ? parseMergeSubject(c.subject) : null;
    const base = c.parents.length > 1 ? ancestorsOf(c.parents[0]) : null;
    return c.parents.map((p, i) => {
      const o = state.owner.get(p);
      const name = (i === 0 && info?.into) || (i === 1 && info?.from) || o?.name || null;
      const b = name && findBranch(name);
      let n = null;
      if (i > 0 && state.allByHash.has(p)) {
        let added = 0;
        for (const h of ancestorsOf(p)) if (!base.has(h)) added++;
        n = added ? commits(added) : 'nichts Neues';
      }
      const role = !base ? 'direkter Vorgänger' : i === 0 ? 'Ziel des Merges' : `Quelle${info?.pr && i === 1 ? ` · PR #${esc(info.pr)}` : ''}`;
      return relRow({ hash: p, name: b ? b.name : name, deleted: !!name && !b, role, n });
    });
  }

  /** Hinweis bei Commits ohne eigenen Inhalt. */
  function emptyNote(c) {
    if (!c.emptyOf) return '';
    const text = c.emptyOf === c.parents[0]
      ? `${c.parents.length > 1 ? 'Dieser Merge' : 'Dieser Commit'} ändert keine Dateien. Der Stand ist derselbe wie bei ${hashLink(c.emptyOf)}.`
      : `Dieser Merge übernimmt den Stand der Quelle ${hashLink(c.emptyOf)} unverändert.`;
    return `<p class="d-note">${text}</p>`;
  }

  function overviewHtml(c) {
    const after = childRows(c);
    const before = parentRows(c);
    return `<div id="d-message"></div>
      ${emptyNote(c)}
      ${section('Danach')}
      ${after.length ? `<div class="h-list">${after.join('')}</div>` : empty('Noch nichts – hier endet die Linie.')}
      ${section('Davor')}
      ${before.length ? `<div class="h-list">${before.join('')}</div>` : empty('Nichts – hier beginnt das Repository.')}
      <div class="d-actions"><button class="btn small" data-act="new-branch">${I('branch')}Branch von hier erstellen</button></div>`;
  }

  // ---------- Dateien ----------
  function filesHtml(c) {
    if (!files.length) return empty('Dieser Commit ändert keine Dateien.');
    const sum = (k) => files.reduce((n, f) => n + (f[k] || 0), 0);
    const rows = files.slice(0, MAX_FILES).map((f, i) => window.Compare.fileHtml(f, { i, open: f.open, diff: f.diff })).join('');
    return `<div class="d-files-head">${count(files.length, 'Datei', 'Dateien')}<span class="cmp-nums"><span class="add">+${sum('add')}</span> <span class="del">−${sum('del')}</span></span>${c.parents.length > 1 ? `<span class="muted">gegenüber ${hashLink(c.parents[0])}</span>` : ''}</div>
      ${rows}${files.length > MAX_FILES ? empty(`Nur die ersten ${MAX_FILES} Dateien sind dargestellt.`) : ''}`;
  }

  async function toggleFile(i) {
    const f = files[i];
    const c = current;
    if (!f) return;
    f.open = !f.open;
    const redraw = () => {
      const el = pane('files').querySelector(`[data-file="${i}"]`)?.closest('.cmp-file');
      if (el) el.outerHTML = window.Compare.fileHtml(f, { i, open: f.open, diff: f.diff });
    };
    if (f.open && f.diff == null) {
      f.diff = '<p class="d-empty pad">Lade Diff…</p>';
      redraw();
      try {
        f.diff = window.Compare.diffHtml(await window.api.commitDiff(state.repo, c.hash, f.path, f.from));
      } catch (err) {
        f.diff = null;
        f.open = false;
        toast(cleanErr(err), true);
      }
      if (current !== c) return;
    }
    redraw();
  }

  // ---------- Branches ----------
  /** Eine Zeile je Branch; lokaler und Remote-Branch gleichen Namens zusammengefasst. */
  function branchRow(g) {
    const main = g.local || g.remotes[0];
    const f = state.forks.get(main);
    const origin = f?.from ? `abgezweigt von <b>${esc(f.from)}</b> bei ${hashLink(f.at)} · ${commits(f.ahead)} seitdem`
      : f?.root ? 'Hauptbranch' : 'Abzweigpunkt nicht geladen';
    const places = [g.local ? 'lokal' : '', ...g.remotes.map((r) => r.split('/')[0])].filter(Boolean).join(' + ');
    return `<div class="d-branch">
      <div class="d-branch-top">${chip(main)}<span class="d-places">${esc(places)}</span></div>
      <div class="h-meta">${origin}</div></div>`;
  }

  function branchesHtml(c, containedIn) {
    const groups = new Map(); // Name ohne Remote -> { local, remotes }
    const add = (name) => {
      const b = state.data.branches.find((x) => x.name === name);
      if (!b) return; // ausgeblendet oder nicht mehr vorhanden
      const key = plainName(b);
      if (!groups.has(key)) groups.set(key, { key, local: null, remotes: [] });
      const g = groups.get(key);
      if (!b.remote) g.local = name;
      else if (!g.remotes.includes(name)) g.remotes.push(name);
    };
    const forked = forksAt(c.hash);
    [...containedIn, ...forked].forEach(add);
    const keyOf = (name) => plainName(state.data.branches.find((x) => x.name === name) || { name });
    const tips = new Set(c.refs.filter((r) => r.type === 'local' || r.type === 'remote').map((r) => keyOf(r.name)));
    const forkKeys = new Set(forked.map(keyOf));

    const parts = { here: [], fork: [], rest: [] };
    for (const g of groups.values()) parts[tips.has(g.key) ? 'here' : forkKeys.has(g.key) ? 'fork' : 'rest'].push(g);
    const block = (title, list) => (list.length
      ? section(title, list.length) + list.slice(0, MAX_BRANCHES).map(branchRow).join('') + (list.length > MAX_BRANCHES ? empty(`+${list.length - MAX_BRANCHES} weitere`) : '')
      : '');
    return {
      n: groups.size,
      html: block('Spitze auf diesem Commit', parts.here) + block('Zweigt hier ab', parts.fork) + block('Enthält diesen Commit', parts.rest)
        || empty('In keinem Branch enthalten, zum Beispiel nur über einen Tag erreichbar.'),
    };
  }

  // ---------- Vergleich ----------
  /** Zuletzt gewähltes Vergleichsziel je Repository (lesen bzw. setzen). */
  function compareTarget(value) {
    const all = JSON.parse(localStorage.getItem('compareTargets') || '{}');
    if (value === undefined) return all[state.repo] || null;
    all[state.repo] = value;
    localStorage.setItem('compareTargets', JSON.stringify(all));
    return value;
  }

  /** Vergleich des gewählten Commits (bzw. seines Branches) mit einem anderen Branch. */
  function mountCompare(c) {
    if (compareFor === c) return;
    compareFor = c;
    const d = state.data;
    const shown = d.branches.filter((b) => els.remotes.checked || !b.remote);
    const onCommit = c.refs.filter((r) => r.type === 'local' || r.type === 'remote');
    const own = onCommit.find((r) => r.type === 'local') || onCommit[0];
    const baseLabel = own ? own.name : short(c.hash);
    const ownBranch = own && d.branches.find((b) => b.name === own.name);

    // Vorschläge: Hauptbranch, aktueller Branch, Herkunft und Remote-Gegenstück
    const suggest = [];
    const root = shown.find((b) => !b.remote && ['main', 'master', 'trunk'].includes(b.name)) || shown.find((b) => state.forks.get(b.name)?.root);
    if (root) suggest.push(root.name);
    if (d.head && d.head !== 'HEAD') suggest.push(d.head);
    const fork = own && state.forks.get(own.name);
    if (fork?.from) suggest.push(fork.from);
    if (ownBranch?.upstream) suggest.push(ownBranch.upstream);
    for (const b of shown) if (b.hash !== c.hash && suggest.length < 6 && (b.date > Date.now() - 14 * 864e5)) suggest.push(b.name);

    pane('compare').innerHTML = '<div class="cmp"></div>';
    window.Compare.mount(pane('compare').firstChild, {
      repo: state.repo,
      base: c.hash,
      baseLabel,
      branches: shown.filter((b) => b.name !== baseLabel),
      suggest: suggest.filter((n) => n !== baseLabel && !onCommit.some((r) => r.name === n)),
      colorOf: (n) => branchColor(n),
      jump: (hash) => jumpToCommit(hash),
      relTime,
      getTarget: () => compareTarget(),
      setTarget: (t) => compareTarget(t),
      onSwap: (_target, targetHash) => {
        compareTarget(baseLabel);
        jumpToCommit(targetHash);
      },
    });
  }

  // ---------- Historie ----------
  const historyPrefs = (() => {
    try { return { mode: 'line', order: 'desc', ...JSON.parse(localStorage.getItem('historyPrefs') || '{}') }; } catch { return { mode: 'line', order: 'desc' }; }
  })();

  /**
   * Commits vor (und inkl.) c.
   * mode 'line': erste Eltern – der Weg dieses Branches zurück bis zu seinem Ursprung.
   * mode 'all':  alle Vorfahren, auch hineingemergte Commits, nach Datum.
   * Nutzt alle geladenen Commits (auch die bei „Nur Struktur“ ausgeblendeten).
   */
  function historyOf(c, mode) {
    const by = state.allByHash;
    const list = [];
    if (mode === 'line') {
      const seen = new Set();
      for (let cur = by.get(c.hash); cur && !seen.has(cur.hash); cur = by.get(cur.parents[0])) {
        seen.add(cur.hash);
        list.push(cur);
      }
    } else {
      for (const h of ancestorsOf(c.hash)) list.push(by.get(h));
      list.sort((a, b) => b.time - a.time);
    }
    // Reicht die Historie über die geladenen Commits hinaus?
    const cut = list.some((x) => (mode === 'line' ? x.parents.slice(0, 1) : x.parents).some((p) => !by.has(p)));
    return { list, cut };
  }

  function mountHistory(c) {
    const box = pane('history');
    let shown = 200;
    const render = () => {
      const { list, cut } = historyOf(c, historyPrefs.mode);
      setCount('history', list.length);
      const items = historyPrefs.order === 'asc' ? list.slice().reverse() : list;
      const lineMode = historyPrefs.mode === 'line';
      let prevOwner;
      const rows = items.slice(0, shown).map((x) => {
        const own = state.owner.get(x.hash);
        const name = own?.name || null;
        let head = '';
        // In der Branch-Linie: Wechsel des Branches als Zwischenüberschrift
        if (lineMode && name !== prevOwner) {
          head = `<div class="h-group">${name ? chip(name, { deleted: own.deleted }) : '<span class="muted">ohne Branch</span>'}</div>`;
          prevOwner = name;
        }
        return `${head}<div class="h-item${x.hash === c.hash ? ' current' : ''}${state.rowByHash.has(x.hash) ? '' : ' off'}" data-hash="${esc(x.hash)}" style="--bc:${name ? branchColor(name) : NEUTRAL}" title="${esc(x.subject)}\n${esc(x.hash)}">
          <span class="h-dot${x.parents.length > 1 ? ' merge' : ''}"></span>
          <span class="h-main"><span class="h-subj">${esc(x.subject)}</span>
            <span class="h-meta"><span class="mono">${short(x.hash)}</span> · ${esc(x.author)} · <span title="${esc(relTime(x.time))}">${esc(dtf.format(x.time))}</span>${!lineMode && name ? ` · <span class="h-owner">${esc(name)}</span>` : ''}</span></span>
        </div>`;
      }).join('');
      const rest = items.length - shown;
      box.innerHTML = `
        <div class="h-bar">
          <div class="segmented">
            <button data-mode="line" class="${lineMode ? 'active' : ''}" title="Nur über die ersten Eltern: der Weg dieses Branches zurück bis zum Ursprung">Branch-Linie</button>
            <button data-mode="all" class="${lineMode ? '' : 'active'}" title="Alle Vorfahren, auch Commits, die hineingemergt wurden">Alle Vorfahren</button>
          </div>
          <button class="btn small h-order" title="Sortierung umkehren">${historyPrefs.order === 'asc' ? '↑ Älteste zuerst' : '↓ Neueste zuerst'}</button>
        </div>
        <div class="h-list">${rows}</div>
        ${rest > 0 ? `<button class="btn small h-more">Weitere ${Math.min(500, rest)} von ${rest.toLocaleString('de-DE')} anzeigen</button>` : ''}
        ${cut ? empty(`Ältere Commits sind nicht geladen. Erhöhe das Limit unter „Anzeige“ (jetzt ${els.limit.value}).`) : ''}`;
      const save = () => { localStorage.setItem('historyPrefs', JSON.stringify(historyPrefs)); render(); };
      box.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => { historyPrefs.mode = b.dataset.mode; shown = 200; save(); }));
      box.querySelector('.h-order').addEventListener('click', () => { historyPrefs.order = historyPrefs.order === 'asc' ? 'desc' : 'asc'; save(); });
      box.querySelector('.h-more')?.addEventListener('click', () => { shown += 500; render(); });
    };
    render();
  }

  // ---------- Tabs ----------
  const pane = (name) => els.detailsBody.querySelector(`.d-tab[data-tab="${name}"]`);
  function setCount(name, n) {
    document.querySelector(`#details-tabs [data-tab="${name}"] .d-count`).textContent = n == null ? '' : n.toLocaleString('de-DE');
  }

  function setTab(name) {
    tab = name;
    localStorage.setItem('detailsTab', name);
    document.querySelectorAll('#details-tabs button').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === name);
      b.setAttribute('aria-selected', b.dataset.tab === name);
    });
    els.detailsBody.querySelectorAll('.d-tab').forEach((t) => t.classList.toggle('hidden', t.dataset.tab !== name));
    // Der Vergleich fragt git ab – erst laden, wenn er sichtbar ist
    if (name === 'compare' && current) mountCompare(current);
  }

  // ---------- Anzeigen ----------
  async function show(c) {
    // Im Graph vereinfachte/ausgeblendete Eltern hier unverändert zeigen
    const full = state.allByHash.get(c.hash);
    if (full) c = { ...c, parents: full.parents };
    const my = ++token;
    const sameCommit = current?.hash === c.hash;
    const scroll = sameCommit ? els.detailsBody.scrollTop : 0;
    current = c;
    files = [];
    compareFor = null;
    els.details.classList.remove('hidden');
    renderHead(c);
    els.detailsBody.innerHTML = TABS.map((t) => `<div class="d-tab" data-tab="${t}" role="tabpanel"></div>`).join('');
    pane('overview').innerHTML = overviewHtml(c);
    pane('files').innerHTML = empty('Lade Dateien…');
    pane('branches').innerHTML = empty('Lade Branches…');
    setCount('files', null);
    setCount('branches', null);
    mountHistory(c);
    setTab(tab);
    els.detailsBody.scrollTop = scroll;

    try {
      const info = await window.api.commit(state.repo, c.hash);
      if (my !== token) return;
      const body = info.body.split('\n').slice(1).join('\n').trim();
      if (body) $('d-message').innerHTML = `<p class="d-body">${esc(body)}</p>`;
      files = info.files;
      pane('files').innerHTML = filesHtml(c);
      setCount('files', files.length);
      const br = branchesHtml(c, info.containedIn);
      pane('branches').innerHTML = br.html;
      setCount('branches', br.n);
      els.detailsBody.scrollTop = scroll;
    } catch (err) {
      if (my !== token) return;
      for (const t of ['files', 'branches']) pane(t).innerHTML = `<p class="cmp-err">${esc(cleanErr(err))}</p>`;
    }
  }

  // ---------- Ereignisse ----------
  document.querySelectorAll('#details-tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('d-hash').addEventListener('click', () => {
    navigator.clipboard.writeText(current.hash);
    toast('Commit-Hash kopiert');
  });
  $('btn-wide').addEventListener('click', () => {
    els.details.classList.toggle('wide');
    localStorage.setItem('detailsWide', els.details.classList.contains('wide') ? '1' : '');
    renderVisible();
  });
  if (localStorage.getItem('detailsWide')) els.details.classList.add('wide');
  // Ein Listener für alles Klickbare: das innerste Element gewinnt (Chip vor Zeile)
  els.details.addEventListener('click', (e) => {
    if (!current || e.target.closest('.cmp')) return; // der Vergleich behandelt seine Klicks selbst
    const t = e.target.closest('[data-focus],[data-deleted],[data-hash],[data-file],[data-act]');
    if (!t) return;
    const d = t.dataset;
    if (d.focus) focusBranch(d.focus);
    else if (d.deleted) focusBranch(d.deleted);
    else if (d.hash) jumpToCommit(d.hash);
    else if (d.file) toggleFile(Number(d.file));
    else if (d.act === 'new-branch') window.Branches?.create({ start: current.hash, startLabel: short(current.hash) });
  });

  return { show };
};
