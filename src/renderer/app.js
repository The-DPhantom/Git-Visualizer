'use strict';

(() => {
  // Zeilenhöhe / Spurbreite / Knotengröße hängen von der Ansicht (Liste / nur Graph / Diagramm) und vom Kompaktmodus ab.
  // Die Diagramm-Ansicht zeichnet selbst; ihre Werte gelten nur für die (dann verborgene) Liste.
  const SIZES = {
    list: { row: 30, lane: 18, pad: 10, node: 5 },
    graph: { row: 28, lane: 28, pad: 10, node: 5 },
    diagram: { row: 30, lane: 18, pad: 10, node: 5 },
    listCompact: { row: 22, lane: 13, pad: 6, node: 3.8 },
    graphCompact: { row: 22, lane: 20, pad: 6, node: 3.8 },
    diagramCompact: { row: 22, lane: 13, pad: 6, node: 3.8 },
  };
  let ROW_H = SIZES.list.row;
  let LANE_W = SIZES.list.lane;
  let GRAPH_PAD = SIZES.list.pad;
  let NODE_R = SIZES.list.node;
  const TOP_PAD = 16; // Luft über der ersten Zeile, damit Markierungen dort nicht abgeschnitten werden
  const MAX_LANES = 40;
  const OVERSCAN = 15;
  const MAX_REFS_COMPACT = 2;
  const CONT_COLOR = '#e879f9'; // Fortsetzung eines fokussierten Branches
  const { similarity, parseMergeSubject, computeLayout, computeBranchLayout, sinkEmptyCommits, inferBranches, ancestors, computeForks, simplifyCommits, plainName, PALETTE } = window.GraphLayout;

  const $ = (id) => document.getElementById(id);
  const els = {
    repoList: $('repo-list'), repoEmpty: $('repo-empty'),
    branchList: $('branch-list'), branchFilter: $('branch-filter'), branchCount: $('branch-count'),
    repoName: $('repo-name'), repoMeta: $('repo-meta'),
    search: $('search'), simplify: $('opt-simplify'), content: $('opt-content'), remotes: $('opt-remotes'), limit: $('opt-limit'),
    lanes: $('opt-lanes'), compact: $('opt-compact'),
    fetch: $('btn-fetch'), refresh: $('btn-refresh'),
    viewport: $('viewport'), spacer: $('spacer'), svg: $('graph-svg'), rows: $('rows'),
    placeholder: $('placeholder'), placeholderText: $('placeholder-text'),
    details: $('details'), detailsBody: $('details-body'),
    statusLeft: $('status-left'), statusRight: $('status-right'), toast: $('toast'),
    hGraph: document.querySelector('.h-graph'),
    viewBtns: document.querySelectorAll('#view-switch button'),
  };

  const state = {
    repos: [],
    repo: null,
    data: null,
    layout: null,
    rowByHash: new Map(),
    selected: -1,
    highlight: null, // Branch-Fokus: { name, set, tipRow, beyond, time }
    matches: null, // Set von Zeilen
    lastLoad: 0,
    loading: false,
    view: 'list', // 'list' | 'graph'
    forks: new Map(), // Branchname -> { from, at, ahead } | { root } | { unknown }
    forkPoints: new Map(), // Commit-Hash -> [Branchnamen]
    owner: new Map(), // Commit-Hash -> { name, deleted, pr, merge } (Branch, zu dem der Commit gehört)
    ghosts: new Map(), // Commit-Hash -> { name, pr, merge } (letzter Commit eines gelöschten Branches)
    totalCommits: 0,
    customColors: {}, // Branchname (ohne Remote) -> '#rrggbb'
    laneOverride: new Map(), // Farbindex -> eigene Farbe
    deleted: new Map(), // Name -> gelöschter Branch { name, hash, pr, merge, commits }
    allByHash: new Map(), // alle geladenen Commits (auch bei „Nur Struktur“)
    detailsTab: ['files', 'history'].includes(localStorage.getItem('detailsTab')) ? localStorage.getItem('detailsTab') : 'overview',
  };
  // Globale Einstellungen (auch für chat.js / branches.js)
  window.AppSettings = { language: 'de', branchColors: {}, shownDeleted: {} };
  const deletedShown = (name) => (window.AppSettings.shownDeleted[state.repo] || []).includes(name);

  // ---------- Hilfsfunktionen ----------
  const I = (n) => window.Icons.icon(n);
  /** Branchname mit Umbruchstellen nach „/“, „-“ und „_“ (für lange Namen in der Seitenleiste). */
  const breakable = (name) => esc(name).replace(/([/_-])/g, '$1<wbr>');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (h) => (h || '').slice(0, 8);
  const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'auto' });
  const dtf = new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short' });

  function relTime(ms) {
    const diff = (ms - Date.now()) / 1000;
    const abs = Math.abs(diff);
    const units = [['year', 31536000], ['month', 2592000], ['week', 604800], ['day', 86400], ['hour', 3600], ['minute', 60]];
    for (const [u, s] of units) if (abs >= s) return rtf.format(Math.round(diff / s), u);
    return 'gerade eben';
  }

  let toastTimer;
  function toast(msg, isError = false) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('error', isError);
    els.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), isError ? 6000 : 3000);
  }

  // Farbe einer Spur: eigene Branch-Farbe (falls gesetzt), sonst Palette.
  // Im Branch-Fokus hat die Farbe des fokussierten Branches Vorrang: ähnliche Spuren werden umgefärbt.
  const baseColorOf = (idx) =>
    state.laneOverride.get(idx) || PALETTE[(state.layout?.slots?.[idx] ?? idx) % PALETTE.length];
  function colorOf(idx) {
    const hl = state.highlight;
    if (!hl || !state.layout) return baseColorOf(idx);
    if (!hl.remap) hl.remap = focusRemap(hl);
    return hl.remap.get(idx) || baseColorOf(idx);
  }

  /** Farbindex -> Ersatzfarbe für alle Spuren, die der Farbe des fokussierten Branches ähneln. */
  function focusRemap(hl) {
    const remap = new Map();
    const rows = state.layout.rows;
    const commits = state.data.commits;
    const key = colorKey(hl.name);
    const own = new Set(); // Spuren des fokussierten Branches behalten ihre Farbe
    if (hl.tipRow != null) own.add(rows[hl.tipRow].color);
    commits.forEach((c, i) => {
      const o = state.owner.get(c.hash);
      if (o && colorKey(o.name) === key) own.add(rows[i].color);
    });
    if (!own.size) return remap;
    const focus = customColor(hl.name) || baseColorOf(rows[hl.tipRow ?? [...own][0]]?.color ?? [...own][0]);
    // Ersatzfarben: Palettenfarben, die sich deutlich von der Fokusfarbe unterscheiden
    const spare = PALETTE.filter((p) => similarity(p, focus) < 0.15);
    if (!spare.length) return remap;
    let k = 0;
    const check = (idx) => {
      if (own.has(idx) || remap.has(idx)) return;
      if (similarity(baseColorOf(idx), focus) >= 0.35) remap.set(idx, spare[k++ % spare.length]);
    };
    for (const r of rows) {
      check(r.color);
      for (const s of r.segments) check(s.color);
      for (const s of r.stubs) check(s.color);
    }
    return remap;
  }

  /** Schlüssel für eigene Farben: Branchname ohne Remote-Präfix (origin/x und x teilen sich die Farbe). */
  function colorKey(name) {
    const b = state.data?.branches.find((x) => x.name === name);
    return b ? plainName(b) : name;
  }
  const customColor = (name) => (name ? state.customColors[colorKey(name)] || null : null);

  /**
   * Gelöschte Branches (Name aus Merge-Nachrichten): je Name die neueste Spitze,
   * PR-Nummer, Merge-Commit und Anzahl der Commits, die nur ihm gehören.
   */
  /**
   * Über die App gelöschte Branches (gemerkt mit letztem Stand): ihre noch freie
   * First-Parent-Kette zuordnen und die Spitze als gelöschten Branch markieren.
   * Rückgabe: Map Name -> Eintrag { name, hash, remote, at } (neuester je Name)
   */
  function addLoggedDeleted(data, owner, ghosts, live) {
    const liveNames = new Set(live.map((b) => plainName(b)));
    const byHash = new Map(data.commits.map((c) => [c.hash, c]));
    const res = new Map();
    for (const d of data.deletedLog || []) {
      if (liveNames.has(d.name) || !byHash.has(d.hash)) continue;
      const prev = res.get(d.name);
      if (!prev || d.at > prev.at) res.set(d.name, d);
    }
    for (const d of res.values()) {
      const meta = { name: d.name, deleted: true, pr: null, merge: null, logged: d };
      let cur = byHash.get(d.hash);
      while (cur && !owner.has(cur.hash)) {
        owner.set(cur.hash, meta);
        cur = byHash.get(cur.parents[0]);
      }
      if (!ghosts.has(d.hash)) ghosts.set(d.hash, meta);
    }
    return res;
  }

  function collectDeleted(data, ghosts, owner, live, logged = new Map()) {
    const liveNames = new Set(live.map((b) => plainName(b)));
    const res = new Map();
    // Über die App gelöscht: Spitze ist der gemerkte Stand
    for (const d of logged.values()) {
      const c = state.allByHash.get(d.hash);
      res.set(d.name, { name: d.name, hash: d.hash, pr: null, merge: null, remote: false, deleted: true, date: c?.time || d.at, commits: 0, logged: d });
    }
    for (const c of data.commits) { // neueste zuerst
      const g = ghosts.get(c.hash);
      if (!g?.name || liveNames.has(g.name)) continue;
      const known = res.get(g.name);
      if (known) { // über die App gelöscht: PR-Angaben ergänzen
        if (known.logged && !known.merge && g.merge) Object.assign(known, { pr: g.pr, merge: g.merge });
        continue;
      }
      res.set(g.name, { name: g.name, hash: c.hash, pr: g.pr, merge: g.merge, remote: false, deleted: true, date: c.time, commits: 0 });
    }
    // Gelöschte Ziel-Branches (nur aus „Merge … into X“ bekannt)
    for (const c of data.commits) {
      const o = owner.get(c.hash);
      if (!o?.deleted || !o.name || liveNames.has(o.name) || res.has(o.name)) continue;
      res.set(o.name, { name: o.name, hash: c.hash, pr: null, merge: null, remote: false, deleted: true, date: c.time, commits: 0 });
    }
    for (const info of owner.values()) {
      const d = info.deleted && res.get(info.name);
      if (d) d.commits++;
    }
    return res;
  }

  /**
   * Commits nicht eingeblendeter gelöschter Branches aus dem Graphen nehmen.
   * Merges verlieren dadurch den Elternteil des gelöschten Branches (keine Seitenspur mehr);
   * ein entfernter erster Elternteil wird durch den nächsten sichtbaren Vorfahren ersetzt.
   * Die echten Eltern bleiben in realParents für das Detailpanel erhalten.
   */
  function dropHiddenDeleted(commits, owner) {
    const drop = new Set();
    for (const c of commits) {
      const o = owner.get(c.hash);
      if (o?.deleted && state.deleted.has(o.name) && !deletedShown(o.name)) drop.add(c.hash);
    }
    if (!drop.size) return commits;
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const visible = (p) => {
      for (let n = 0; p && drop.has(p) && n < 100000; n++) p = byHash.get(p)?.parents[0];
      return p;
    };
    const out = [];
    for (const c of commits) {
      if (drop.has(c.hash)) continue;
      if (!c.parents.some((p) => drop.has(p))) { out.push(c); continue; }
      const [first, ...rest] = c.parents;
      const parents = [];
      const f = drop.has(first) ? visible(first) : first;
      if (f) parents.push(f);
      for (const p of rest) if (!drop.has(p) && !parents.includes(p)) parents.push(p);
      out.push({ ...c, parents, realParents: c.parents, hiddenSide: true });
    }
    return out;
  }

  /** Spurfarben aus den eigenen Branch-Farben ableiten (Besitzer der obersten Zeile je Spurfarbe). */
  function computeLaneOverrides() {
    state.laneOverride = new Map();
    if (!state.data || !Object.keys(state.customColors).length) return;
    const seen = new Set();
    state.data.commits.forEach((c, i) => {
      const idx = state.layout.rows[i].color;
      if (seen.has(idx)) return;
      seen.add(idx);
      const own = state.owner.get(c.hash);
      const col = own && customColor(own.name);
      if (col) state.laneOverride.set(idx, col);
    });
  }
  const graphWidth = () => {
    const lanes = Math.min((state.layout?.maxCol ?? 0) + 1, MAX_LANES);
    return Math.max(lanes * LANE_W + GRAPH_PAD * 2, 60);
  };
  const xOf = (col) => GRAPH_PAD + col * LANE_W + LANE_W / 2;
  const yOf = (row) => row * ROW_H + ROW_H / 2;

  // ---------- Repositories ----------
  function renderRepos() {
    els.repoList.innerHTML = '';
    els.repoEmpty.classList.toggle('hidden', state.repos.length > 0);
    const sorted = [...state.repos].sort((a, b) => baseName(a).localeCompare(baseName(b), 'de'));
    for (const repo of sorted) {
      const li = document.createElement('li');
      li.className = 'repo-item' + (repo === state.repo ? ' active' : '');
      li.title = repo;
      li.innerHTML = `
        <span class="repo-icon"></span>
        <div class="repo-text">
          <div class="repo-name">${esc(baseName(repo))}</div>
          <div class="repo-path">${esc(repo)}</div>
        </div>
        <button class="icon-btn repo-menu" data-act="folder" title="Im Explorer öffnen">${I('folder')}</button>
        <button class="icon-btn repo-menu" data-act="remove" title="Aus Liste entfernen">${I('x')}</button>`;
      li.addEventListener('click', async (e) => {
        const act = e.target.dataset?.act;
        if (act === 'folder') { e.stopPropagation(); window.api.openFolder(repo); return; }
        if (act === 'remove') {
          e.stopPropagation();
          state.repos = await window.api.removeRepo(repo);
          if (state.repo === repo) clearRepo();
          renderRepos();
          return;
        }
        openRepo(repo);
      });
      els.repoList.appendChild(li);
    }
  }

  function baseName(p) {
    return p.split(/[\\/]/).filter(Boolean).pop() || p;
  }

  function clearRepo() {
    state.repo = null; state.data = null; state.layout = null;
    els.repoName.textContent = 'Kein Repository gewählt';
    els.repoMeta.innerHTML = '';
    els.branchList.innerHTML = '';
    els.branchCount.textContent = '';
    els.placeholderText.textContent = 'Wähle links ein Repository aus oder füge eines hinzu.';
    els.placeholder.classList.remove('hidden');
    els.details.classList.add('hidden');
    els.statusLeft.textContent = '';
    els.statusRight.textContent = '';
    window.dispatchEvent(new Event('repo-changed'));
  }

  async function openRepo(repo) {
    if (state.repo !== repo) {
      state.selected = -1;
      state.highlight = null;
      els.details.classList.add('hidden');
      els.viewport.scrollTop = 0;
    }
    const changed = state.repo !== repo;
    state.repo = repo;
    renderRepos();
    window.api.setLastRepo(repo);
    if (changed) window.dispatchEvent(new Event('repo-changed'));
    await loadGraph();
    checkPrWatch(true);
  }

  // ---------- Laden ----------
  async function loadGraph({ silent = false } = {}) {
    if (!state.repo || state.loading) return;
    state.loading = true;
    const repo = state.repo;
    const prevSelectedHash = state.data?.commits[state.selected]?.hash;
    if (!silent) {
      els.placeholderText.textContent = 'Lade Commit-Historie…';
      if (!state.data || state.data.repo !== repo) els.placeholder.classList.remove('hidden');
      els.statusLeft.textContent = 'Lade…';
    }
    const t0 = performance.now();
    try {
      const data = await window.api.graph(repo, {
        limit: Number(els.limit.value),
        remotes: els.remotes.checked,
      });
      if (state.repo !== repo) return; // inzwischen anderes Repo gewählt
      // Ausgeblendete Branches separat halten – überall sonst zählen sie nicht
      data.hiddenBranches = data.branches.filter((b) => b.hidden);
      data.branches = data.branches.filter((b) => !b.hidden);

      // Abzweigpunkte auf der vollständigen Historie bestimmen
      const shownBranches = data.branches.filter((b) => els.remotes.checked || !b.remote);
      const { forks, forkPoints } = computeForks(data.commits, shownBranches, data.head);
      state.forks = forks;
      state.forkPoints = forkPoints;
      state.totalCommits = data.commits.length;
      // Leere Commits/Merges: gleicher Dateistand wie ein Elternteil (vor dem Vereinfachen bestimmen)
      const treeOf = new Map(data.commits.map((c) => [c.hash, c.tree]));
      for (const c of data.commits) {
        const same = c.parents.find((p) => treeOf.get(p) === c.tree);
        if (same) c.emptyOf = same;
      }
      // Zugehörigkeit zu Branches, auch gelöschten (Name aus der Merge-Nachricht)
      const { owner, ghosts } = inferBranches(data.commits, shownBranches, data.head);
      const logged = addLoggedDeleted(data, owner, ghosts, shownBranches);
      state.owner = owner;
      state.ghosts = ghosts;
      state.allByHash = new Map(data.commits.map((c) => [c.hash, c]));
      state.deleted = collectDeleted(data, ghosts, owner, shownBranches, logged);
      data.commits = dropHiddenDeleted(data.commits, owner);
      state.customColors = window.AppSettings.branchColors[repo] || {};
      if (els.simplify.checked) data.commits = simplifyCommits(data.commits, new Set([...forkPoints.keys(), ...ghosts.keys()]));
      if (els.content.checked) data.commits = sinkEmptyCommits(data.commits);

      state.data = data;
      state.rowByHash = new Map(data.commits.map((c, i) => [c.hash, i]));
      state.layout = buildLayout(data);
      computeLaneOverrides();
      state.selected = prevSelectedHash && state.rowByHash.has(prevSelectedHash) ? state.rowByHash.get(prevSelectedHash) : -1;
      if (state.highlight) {
        const b = data.branches.find((x) => x.name === state.highlight.name)
          || (deletedShown(state.highlight.name) ? state.deleted.get(state.highlight.name) : null);
        state.highlight = b ? makeHighlight(b) : null;
      }
      state.lastLoad = Date.now();
      renderHeader();
      renderBranches();
      applySearch(false);
      layoutViewport();
      renderVisible();
      if (!data.commits.length) {
        els.placeholderText.textContent = 'Dieses Repository hat noch keine Commits.';
        els.placeholder.classList.remove('hidden');
      } else {
        els.placeholder.classList.add('hidden');
      }
      const ms = Math.round(performance.now() - t0);
      const shown = els.simplify.checked
        ? `${data.commits.length.toLocaleString('de-DE')} von ${state.totalCommits.toLocaleString('de-DE')} Commits (nur Struktur)`
        : `${data.commits.length.toLocaleString('de-DE')} Commits`;
      els.statusLeft.textContent = `${shown}${data.truncated ? ` (auf ${data.limit.toLocaleString('de-DE')} begrenzt)` : ''} · ${data.branches.filter((b) => !b.remote).length} lokale / ${data.branches.filter((b) => b.remote).length} Remote-Branches`;
      els.statusRight.textContent = `${repo} · ${ms} ms`;
      state.baseStatus = els.statusLeft.textContent;
      updateFocusStatus();
    } catch (err) {
      if (!silent) {
        els.placeholderText.textContent = 'Repository konnte nicht gelesen werden.';
        els.placeholder.classList.remove('hidden');
        toast(cleanErr(err), true);
        els.statusLeft.textContent = '';
      }
    } finally {
      state.loading = false;
    }
  }

  function buildLayout(data) {
    if (!els.lanes.checked) return computeLayout(data.commits);
    const branches = data.branches.filter((b) => !b.remote || els.remotes.checked);
    return computeBranchLayout(data.commits, branches, data.head);
  }

  /** Layout neu berechnen, ohne Git erneut zu fragen. */
  function relayout() {
    if (!state.data) return;
    state.layout = buildLayout(state.data);
    computeLaneOverrides();
    if (state.highlight) {
      const b = state.data.branches.find((x) => x.name === state.highlight.name)
        || (deletedShown(state.highlight.name) ? state.deleted.get(state.highlight.name) : null);
      state.highlight = b ? makeHighlight(b) : null;
    }
    renderBranches();
    layoutViewport();
    renderVisible();
  }

  /** Größen aus Ansicht (Liste/Graph) und Kompaktmodus übernehmen. */
  function applyDensity() {
    const compact = els.compact.checked;
    const s = SIZES[state.view + (compact ? 'Compact' : '')];
    ROW_H = s.row;
    LANE_W = s.lane;
    GRAPH_PAD = s.pad;
    NODE_R = s.node;
    document.body.classList.toggle('compact', compact);
    document.documentElement.style.setProperty('--row-h', `${ROW_H}px`);
  }

  function cleanErr(err) {
    return String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  function renderHeader() {
    const d = state.data;
    els.repoName.textContent = d.name;
    const parts = [];
    if (d.head && d.head !== 'HEAD') parts.push(`<span class="badge head">⎇ ${esc(d.head)}</span>`);
    else if (d.head === 'HEAD') parts.push('<span class="badge gone">detached HEAD</span>');
    if (d.dirty) parts.push(`<span class="badge behind" title="Geänderte / ungetrackte Dateien">● ${d.dirty} Änderung${d.dirty === 1 ? '' : 'en'}</span>`);
    else parts.push('<span class="badge ahead">✓ sauber</span>');
    els.repoMeta.innerHTML = parts.join('');
  }

  // ---------- Branch-Liste ----------
  function renderBranches() {
    const d = state.data;
    if (!d) return;
    const q = els.branchFilter.value.trim().toLowerCase();
    const list = d.branches.filter((b) => !q || b.name.toLowerCase().includes(q));
    const local = list.filter((b) => !b.remote).sort(sortBranches(d.head));
    const remote = list.filter((b) => b.remote).sort((a, b) => b.date - a.date);
    els.branchCount.textContent = `${d.branches.length}`;
    els.branchList.innerHTML = '';

    const group = (title, items) => {
      if (!items.length) return;
      const h = document.createElement('div');
      h.className = 'branch-group';
      h.textContent = `${title} (${items.length})`;
      els.branchList.appendChild(h);
      for (const b of items) els.branchList.appendChild(branchItem(b, d));
    };
    group('Lokal', local);
    if (els.remotes.checked) group('Remote', remote);
    if (!local.length && !remote.length) {
      els.branchList.innerHTML = '<p class="hint">Keine Branches gefunden.</p>';
    }
    renderDeletedGroup(q);
    renderHiddenGroup(q);
  }

  /**
   * Gruppe „Gelöscht“: Branches, die es nicht mehr gibt (Name aus Merge-Nachrichten).
   * Standardmäßig ausgeblendet – einzeln einblendbar, dann im Graph als ⌀-Label und fokussierbar.
   */
  function renderDeletedGroup(q) {
    const list = [...state.deleted.values()].filter((d) => !q || d.name.toLowerCase().includes(q));
    if (!list.length) return;
    const shownCount = list.filter((d) => deletedShown(d.name)).length;
    const open = localStorage.getItem('deletedOpen') === '1';
    const h = document.createElement('div');
    h.className = 'branch-group deleted-group';
    h.innerHTML = `<span>${open ? '▾' : '▸'} ⌀ Gelöscht (${list.length})${shownCount ? ` · ${shownCount} eingeblendet` : ''}</span>`;
    h.title = 'Branches, die es nicht mehr gibt – über die App gelöscht oder aus Merge-Nachrichten erkannt. Standardmäßig ausgeblendet.';
    h.addEventListener('click', () => {
      localStorage.setItem('deletedOpen', open ? '' : '1');
      renderBranches();
    });
    els.branchList.appendChild(h);
    if (!open) return;
    if (list.length > 1) {
      const all = document.createElement('div');
      all.className = 'deleted-all';
      all.innerHTML = `<button class="link-btn" data-all="1">Alle einblenden</button>${shownCount ? ' · <button class="link-btn" data-all="0">Alle ausblenden</button>' : ''}`;
      all.addEventListener('click', (e) => {
        const v = e.target.dataset?.all;
        if (v != null) setDeletedShown(v === '1' ? list.map((d) => d.name) : null, v === '1');
      });
      els.branchList.appendChild(all);
    }
    for (const d of list) {
      const shown = deletedShown(d.name);
      const color = branchColor(d.name);
      const div = document.createElement('div');
      div.className = 'branch-item deleted-item' + (shown ? ' shown' : '') + (state.highlight?.name === d.name ? ' highlighted' : '');
      div.style.setProperty('--bc', color);
      const lg = d.logged;
      const where = lg ? (lg.remote ? `auf ${lg.remote}` : 'lokal') : '';
      div.title = `Gelöschter Branch „${d.name}“\n${lg ? `Über die App gelöscht (${where}) am ${dtf.format(lg.at)} · letzter Stand ${short(d.hash)}` : d.merge ? `${d.pr ? `Über PR #${d.pr}` : 'Per Merge'} eingeflossen (${short(d.merge)})` : 'Ziel früherer Merges'}\nLetzter Commit: ${dtf.format(d.date)}${shown ? '\n\nKlick: Branch fokussieren' : '\n\nAusgeblendet – „Einblenden“ zeigt ihn im Graph'}`;
      div.innerHTML = `<button class="dot ghost-dot" data-color-anchor title="Farbe von „${esc(d.name)}“ ändern"></button><div class="bmain"><div class="bname" title="${esc(d.name)}">${breakable(d.name)}</div><div class="bmeta"><span class="badge gone">gelöscht</span></div>
        <div class="bfork">${lg
          ? `gelöscht ${esc(relTime(lg.at))} (${esc(where)}) · Stand <span class="link mono" data-jump="${esc(d.hash)}">${short(d.hash)}</span>${d.pr ? ` · PR #${esc(d.pr)}` : ''} · ${d.commits ? `${d.commits} Commit${d.commits === 1 ? '' : 's'} nur hier` : 'Commits stecken noch in anderen Branches'}`
          : `${d.merge ? `${d.pr ? `PR #${esc(d.pr)}` : 'gemergt'} in <span class="link mono" data-jump="${esc(d.merge)}">${short(d.merge)}</span>` : 'Ziel früherer Merges'} · ${d.commits ? `${d.commits} Commit${d.commits === 1 ? '' : 's'}` : 'Commits stecken noch in anderen Branches'} · ${esc(relTime(d.date))}`}</div>
        <div class="b-actions">
          <button class="btn small" data-toggle title="${shown ? 'Wieder ausblenden' : 'Im Graph anzeigen'}">${shown ? `${I('eyeOff')}Ausblenden` : `${I('eye')}Einblenden`}</button>
          <button class="btn small" data-color title="Farbe ändern">${I('palette')}Farbe</button>
          ${lg ? `<button class="btn small" data-restore title="Branch „${esc(d.name)}“ ${lg.remote ? `auf ${esc(lg.remote)}` : 'lokal'} am Stand ${short(d.hash)} wieder anlegen">${I('reset')}Wiederherstellen</button>
          <button class="btn small" data-forget title="Aus der Liste „Gelöscht“ entfernen">${I('x')}Vergessen</button>` : ''}
        </div></div>`;
      div.querySelector('[data-restore]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          await window.api.restoreBranch(state.repo, { name: d.name, hash: d.hash, remote: lg.remote });
          toast(`„${d.name}“ ist wiederhergestellt${lg.remote ? ` (auf ${lg.remote})` : ''}.`);
          await loadGraph({ silent: true });
        } catch (err) {
          toast(cleanErr(err), true);
        }
      });
      div.querySelector('[data-forget]')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        await window.api.forgetDeleted(state.repo, { name: d.name, remote: lg.remote });
        await loadGraph({ silent: true });
      });
      const openColor = (e) => {
        e.stopPropagation();
        window.Branches?.pickColor(d, e.currentTarget.getBoundingClientRect());
      };
      div.querySelector('.dot').addEventListener('click', openColor);
      div.querySelector('[data-color]').addEventListener('click', openColor);
      div.querySelector('[data-jump]')?.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToCommit(e.currentTarget.dataset.jump);
      });
      div.querySelector('[data-toggle]').addEventListener('click', (e) => {
        e.stopPropagation();
        setDeletedShown([d.name], !shown);
      });
      div.addEventListener('click', () => {
        if (!shown) return setDeletedShown([d.name], true).then(() => toggleHighlight(state.deleted.get(d.name), { jump: true }));
        toggleHighlight(d, { jump: true });
      });
      els.branchList.appendChild(div);
    }
  }

  /** Gelöschte Branches ein-/ausblenden (names = null: alle ausblenden). */
  async function setDeletedShown(names, shown) {
    if (!state.repo) return;
    let cur = window.AppSettings.shownDeleted[state.repo] || [];
    if (names == null) cur = await window.api.setDeletedShown(state.repo, null, false);
    else for (const n of names) cur = await window.api.setDeletedShown(state.repo, n, shown);
    window.AppSettings.shownDeleted[state.repo] = cur;
    if (!shown && state.highlight && state.deleted.has(state.highlight.name) && (names == null || names.includes(state.highlight.name))) {
      state.highlight = null;
      if (state.baseStatus) els.statusLeft.textContent = state.baseStatus;
    }
    // Neu laden: Commits ausgeblendeter gelöschter Branches kommen aus dem Graphen bzw. wieder hinein
    await loadGraph({ silent: true });
  }

  /** Eingeklappte Gruppe „Ausgeblendet“ mit Einblenden-Knopf je Branch. */
  function renderHiddenGroup(q) {
    const keys = (state.data.hiddenKeys || []).filter((k) => !q || k.toLowerCase().includes(q));
    if (!keys.length) return;
    const open = localStorage.getItem('hiddenOpen') === '1';
    const h = document.createElement('div');
    h.className = 'branch-group hidden-group';
    h.innerHTML = `<span>${open ? '▾' : '▸'} Ausgeblendet (${keys.length})</span>`;
    h.title = 'Ausgeblendete Branches anzeigen';
    h.addEventListener('click', () => {
      localStorage.setItem('hiddenOpen', open ? '' : '1');
      renderBranches();
    });
    els.branchList.appendChild(h);
    if (!open) return;
    for (const k of keys) {
      const refs = state.data.hiddenBranches.filter((b) => plainName(b) === k).map((b) => b.name);
      const div = document.createElement('div');
      div.className = 'branch-item is-hidden';
      div.title = refs.length ? `Ausgeblendet: ${refs.join(', ')}` : `${k} (existiert nicht mehr)`;
      div.innerHTML = `<span class="dot" style="background:#555b6b"></span><div class="bmain"><div class="btop"><span class="bname">${esc(k)}</span>${refs.length ? '' : '<span class="badge gone">weg</span>'}</div></div><button class="btn small" title="Wieder im Graph und in der Liste anzeigen">${I('eye')}Einblenden</button>`;
      div.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        setBranchHidden(k, false);
      });
      els.branchList.appendChild(div);
    }
  }

  const sortBranches = (head) => (a, b) => (a.name === head ? -1 : b.name === head ? 1 : b.date - a.date);

  function branchItem(b, d) {
    const row = state.rowByHash.get(b.hash);
    const color = customColor(b.name) || (row != null ? colorOf(state.layout.rows[row].color) : '#555b6b');
    const div = document.createElement('div');
    const isCurrent = !b.remote && b.name === d.head;
    div.className = 'branch-item' + (isCurrent ? ' current' : '') + (state.highlight?.name === b.name ? ' highlighted' : '');
    const badges = [];
    if (b.ahead) badges.push(`<span class="badge ahead" title="${b.ahead} Commit(s) vor ${esc(b.upstream)}">↑${b.ahead}</span>`);
    if (b.behind) badges.push(`<span class="badge behind" title="${b.behind} Commit(s) hinter ${esc(b.upstream)}">↓${b.behind}</span>`);
    if (b.gone) badges.push('<span class="badge gone" title="Upstream-Branch existiert nicht mehr">gelöscht</span>');
    if (state.highlight?.continuedKeys.has(plainName(b))) {
      badges.push(`<span class="badge cont" title="Baut auf ${esc(state.highlight.name)} auf – führt ihn weiter">↗ führt fort</span>`);
    }
    div.title = `${b.name}\nLetzter Commit: ${dtf.format(b.date)}${b.upstream ? `\nUpstream: ${b.upstream}` : ''}\n\nKlick: Branch fokussieren (zeigt, bis wohin er reicht) · erneut klicken zum Aufheben`;
    const fork = state.forks.get(b.name);
    let forkLine = '';
    if (fork?.from) {
      const chain = originChain(b.name);
      const root = chain.length > 1 ? chain[chain.length - 1].from : null;
      forkLine = `<div class="bfork" data-jump="${esc(fork.at)}" title="Zum Abzweigpunkt springen${chain.length > 1 ? ` · Herkunft: ${esc(originText(chain))}` : ''}">⑂ von <b>${esc(fork.from)}</b> bei ${short(fork.at)} · ${fork.ahead} Commit${fork.ahead === 1 ? '' : 's'} seitdem${root ? ` · Ursprung <b>${esc(root)}</b>` : ''}</div>`;
    } else if (fork?.root) {
      forkLine = '<div class="bfork muted">Hauptbranch</div>';
    } else if (fork?.unknown) {
      forkLine = '<div class="bfork muted" title="Erhöhe das Commit-Limit, um den Abzweigpunkt zu finden">Abzweigung nicht im geladenen Bereich</div>';
    }
    div.style.setProperty('--bc', color);
    div.innerHTML = `<button class="dot" data-color-anchor style="background:${color}" title="Farbe von „${esc(colorKey(b.name))}“ ändern"></button><div class="bmain"><div class="bname" title="${esc(b.name)}">${breakable(b.name)}</div><div class="bmeta">${badges.join('')}<span class="badge">${esc(relTime(b.date))}</span></div>${forkLine}</div><button class="icon-btn b-menu" title="Aktionen: Branch erstellen, löschen, Pull Request, Farbe">⋯</button>`;
    // Gewählter Branch: Aktionen direkt darunter
    if (state.highlight?.name === b.name) {
      const bar = document.createElement('div');
      bar.className = 'b-actions';
      bar.innerHTML = `
        ${!b.remote && !isCurrent ? `<button class="btn small" data-act="checkout" title="Auf diesen Branch wechseln">${I('checkout')}Auschecken</button>` : ''}
        <button class="btn small" data-act="new" title="Neuen Branch ab ${esc(b.name)} erstellen">${I('plus')}Branch</button>
        <button class="btn small" data-act="pr" title="Pull Request für ${esc(b.name)} erstellen">${I('pr')}Pull Request</button>
        <button class="btn small" data-act="color" title="Farbe ändern">${I('palette')}Farbe</button>
        <button class="btn small" data-act="hide"${isCurrent ? ' disabled title="Der ausgecheckte Branch kann nicht ausgeblendet werden"' : ' title="Branch (lokal und Remote) im Graph und in der Liste ausblenden"'}>${I('eyeOff')}Ausblenden</button>
        <button class="btn small danger" data-act="delete"${isCurrent ? ' disabled title="Der ausgecheckte Branch kann nicht gelöscht werden"' : ` title="${esc(b.name)} löschen"`}>${I('trash')}Löschen</button>`;
      bar.addEventListener('click', (e) => {
        e.stopPropagation();
        const act = e.target.closest('[data-act]')?.dataset.act;
        const B = window.Branches;
        if (!act || !B) return;
        if (act === 'checkout') B.checkout(b);
        if (act === 'new') B.create({ start: b.name, startLabel: b.name });
        if (act === 'pr') B.pullRequest(b);
        if (act === 'color') B.pickColor(b, e.target.closest('[data-act]').getBoundingClientRect());
        if (act === 'hide') setBranchHidden(b.name, true);
        if (act === 'delete') B.remove(b);
      });
      div.querySelector('.bmain').appendChild(bar);
    }
    div.querySelector('[data-jump]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToCommit(fork.at);
    });
    div.querySelector('.dot').addEventListener('click', (e) => {
      e.stopPropagation();
      window.Branches?.pickColor(b, e.currentTarget.getBoundingClientRect());
    });
    div.querySelector('.b-menu').addEventListener('click', (e) => {
      e.stopPropagation();
      window.Branches?.menu(b, e.currentTarget.getBoundingClientRect());
    });
    div.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      window.Branches?.menu(b, { left: e.clientX, bottom: e.clientY, right: e.clientX });
    });
    div.addEventListener('click', () => {
      if (row == null) {
        toast('Der Branch-Tip liegt außerhalb der geladenen Commits – erhöhe das Limit.');
        return;
      }
      toggleHighlight(b, { jump: true });
    });
    return div;
  }

  function jumpToCommit(hash) {
    const row = state.rowByHash.get(hash);
    if (row != null) return selectRow(row, { center: true });
    const o = state.owner.get(hash);
    if (o?.deleted && state.allByHash.has(hash)) toast(`Dieser Commit gehört zum ausgeblendeten gelöschten Branch „${o.name}“ – blende ihn links unter „Gelöscht“ ein.`);
    else toast('Dieser Commit ist nicht geladen – erhöhe das Limit.');
  }

  /** Farbe der Spur, auf der die Spitze eines Branches liegt. */
  function branchColor(name) {
    const own = customColor(name);
    if (own) return own;
    const b = state.data?.branches.find((x) => x.name === name) || state.deleted.get(name);
    const row = b && state.rowByHash.get(b.hash);
    return row != null ? colorOf(state.layout.rows[row].color) : '#8b93a7';
  }

  /** Branches, die an diesem Commit abzweigen (lokal + Remote-Gegenstück zusammengefasst). */
  function forksAt(hash) {
    const names = state.forkPoints.get(hash);
    if (!names) return [];
    const byPlain = new Map();
    for (const n of names) {
      const b = state.data.branches.find((x) => x.name === n);
      const key = b ? plainName(b) : n;
      if (!byPlain.has(key) || (b && !b.remote)) byPlain.set(key, n);
    }
    return [...byPlain.values()];
  }

  /**
   * Branch-Fokus: alle Commits, die zum Branch gehören (Vorfahren der Spitze),
   * plus die Zeile der Spitze und wie viele neuere Commits nicht dazugehören.
   */
  function makeHighlight(b) {
    const commits = state.data.commits;
    const set = ancestors(commits, b.hash);
    const tipRow = state.rowByHash.get(b.hash);
    let beyond = 0;
    if (tipRow != null) for (let i = 0; i < tipRow; i++) if (!set.has(commits[i].hash)) beyond++;

    // Fortsetzung: neuere Commits, die auf der Spitze aufbauen (Nachfahren).
    // Kinder stehen in --date-order immer über ihren Eltern, daher von unten nach oben.
    const cont = new Set();
    if (tipRow != null) {
      for (let i = tipRow - 1; i >= 0; i--) {
        const c = commits[i];
        if (c.parents.some((p) => p === b.hash || cont.has(p))) cont.add(c.hash);
      }
    }
    // Branches, deren Spitze in der Fortsetzung liegt (lokal + Remote zusammengefasst)
    const continuedBy = new Map();
    if (cont.size) {
      const shown = state.data.branches.filter((x) => (els.remotes.checked || !x.remote) && cont.has(x.hash));
      for (const x of shown) {
        const key = plainName(x);
        if (key === plainName(b)) continue;
        const prev = continuedBy.get(key);
        if (prev && (prev.remote ? x.remote : true)) continue; // lokalen Namen bevorzugen
        let added = 0;
        for (const h of ancestors(commits, x.hash)) if (cont.has(h)) added++;
        continuedBy.set(key, { name: x.name, hash: x.hash, remote: x.remote, added });
      }
    }
    // Inhaltlich enthalten: neuere Commits, die nichts Neues bringen (z.B. leere Merges
    // nach einem GitHub-PR) und deren Eltern alle schon im Branch stecken.
    const equiv = new Set();
    if (tipRow != null) {
      const ok = (p) => set.has(p) || equiv.has(p);
      for (let i = tipRow - 1; i >= 0; i--) {
        const c = commits[i];
        if (set.has(c.hash) || cont.has(c.hash)) continue;
        if (c.emptyOf && c.parents.length && c.parents.every(ok)) equiv.add(c.hash);
      }
    }
    // Ziel-Branch des Merges: der Branch, in den dieser Branch (zuerst) gemergt wurde.
    // Gelöschte Branches kennen ihren Merge-Commit; sonst den ersten Merge über der
    // Spitze suchen, der den Branch als weiteren Elternteil hereinholt.
    if (tipRow != null) {
      let mergeHash = b.deleted ? b.merge : null;
      for (let i = tipRow - 1; !mergeHash && i >= 0; i--) {
        const c = commits[i];
        if (c.parents.length < 2) continue;
        const ours = (p) => p === b.hash || cont.has(p); // Spitze oder deren Fortsetzung
        if (!ours(c.parents[0]) && c.parents.slice(1).some(ours)) mergeHash = c.hash;
      }
      const mc = mergeHash && state.allByHash.get(mergeHash);
      if (mc) {
        const info = parseMergeSubject(mc.subject);
        const intoName = state.owner.get(mergeHash)?.name || info?.into;
        const ib = intoName && state.data.branches.find((x) => x.name === intoName);
        const key = ib ? plainName(ib) : intoName;
        if (key && key !== plainName(b)) {
          let entry = continuedBy.get(key);
          if (!entry) {
            entry = { name: intoName, hash: mergeHash, remote: !!ib?.remote, added: 0 };
            continuedBy.set(key, entry);
          }
          entry.merged = { hash: mergeHash, pr: info?.pr || null };
        }
      }
    }
    return {
      name: b.name, set, tipRow, beyond, cont, equiv,
      origin: originChain(b.name),
      // zuerst der Branch, in den gemergt wurde, dann nach Umfang der Fortsetzung
      continuedBy: [...continuedBy.values()].sort((p, q) => (!!q.merged - !!p.merged) || (q.added - p.added)),
      continuedKeys: new Set(continuedBy.keys()),
      time: tipRow != null ? commits[tipRow].time : b.date,
    };
  }

  /**
   * Herkunft eines Branches bis zum Hauptbranch: [{ from, at }, …]
   * z.B. gdd/systeme ← origin/claude/… (bei ecbaad82) ← main (bei 7ea8b6ee).
   */
  function originChain(name) {
    const chain = [];
    const seen = new Set([name]);
    let n = name;
    for (let i = 0; i < 10; i++) {
      const f = state.forks.get(n);
      if (!f?.from || seen.has(f.from)) break;
      chain.push({ from: f.from, at: f.at, ahead: f.ahead });
      seen.add(f.from);
      n = f.from;
    }
    return chain;
  }

  const originText = (chain) => chain.map((c) => c.from).join(' ← ');

  function toggleHighlight(b, { jump = false } = {}) {
    if (state.highlight?.name === b.name) return clearHighlight();
    state.highlight = makeHighlight(b);
    renderBranches();
    if (jump && state.highlight.tipRow != null) selectRow(state.highlight.tipRow, { center: true });
    else renderVisible();
    updateFocusStatus();
  }

  function clearHighlight() {
    if (!state.highlight) return;
    state.highlight = null;
    renderBranches();
    renderVisible();
    if (state.baseStatus) els.statusLeft.textContent = state.baseStatus;
  }

  function updateFocusStatus() {
    const h = state.highlight;
    if (!h) return;
    const other = h.beyond - h.cont.size - h.equiv.size;
    const equivText = h.equiv.size ? ` · ${equivLabel(h)} (inhaltlich enthalten)` : '';
    const contText = h.continuedBy.length
      ? ` · ${h.continuedBy.map((c) => (c.merged ? `gemergt in ${c.name}${c.merged.pr ? ` über PR #${c.merged.pr}` : ''}` : `weitergeführt in ${c.name} (+${c.added})`)).join(', ')}`
      : h.cont.size ? ` · ${h.cont.size} Commit${h.cont.size === 1 ? '' : 's'} bauen darauf auf` : '';
    const originPart = h.origin.length ? ` · abgezweigt aus ${originText(h.origin)}` : '';
    els.statusLeft.textContent = `Fokus: ${h.name}${originPart} · letzter Commit ${dtf.format(h.time)} (${relTime(h.time)})${contText} · ${other} Commit${other === 1 ? '' : 's'} darüber nicht enthalten${equivText} · Esc zum Aufheben`;
  }

  function equivLabel(h) {
    const n = h.equiv.size;
    const merges = [...h.equiv].every((x) => state.data.commits[state.rowByHash.get(x)]?.parents.length > 1);
    return merges ? `${n} leere${n === 1 ? 'r' : ''} Merge${n === 1 ? '' : 's'}` : `${n} leere${n === 1 ? 'r' : ''} Commit${n === 1 ? '' : 's'}`;
  }

  /** Anfangs-Linie des fokussierten Branches: wo er abgezweigt ist und woher er ursprünglich stammt. */
  function focusStartEl() {
    const h = state.highlight;
    const first = h?.origin[0];
    const row = first && state.rowByHash.get(first.at);
    if (row == null) return null;
    const el = document.createElement('div');
    el.className = 'focus-end focus-start';
    el.style.top = `${row * ROW_H}px`;
    el.style.setProperty('--fc', branchColor(h.name));
    const chain = h.origin.map((c, i) => `<b class="fs-b" style="--bc:${branchColor(c.from)}" data-jump="${esc(c.at)}" title="${i === 0 ? `Abzweigpunkt ${short(c.at)}` : `${esc(h.origin[i - 1].from)} zweigt bei ${short(c.at)} aus ${esc(c.from)} ab`} – Klick springt dorthin">${esc(c.from)}</b>`).join('<span class="fs-arrow">←</span>');
    el.innerHTML = `
      <div class="focus-line"></div>
      <span class="focus-label fs-label" title="${esc(h.name)} zweigt bei ${short(first.at)} ab · ${first.ahead} Commit(s) seitdem · Ursprung: ${esc(originText(h.origin))}">
        <span class="fl-start">${I('branch')} Anfang von <b>${esc(h.name)}</b> · aus ${chain}</span></span>`;
    el.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToCommit(b.dataset.jump);
    }));
    return el;
  }

  /** Trennlinie an der Spitze des fokussierten Branches. */
  function focusMarkerEl() {
    const h = state.highlight;
    if (!h || h.tipRow == null) return null;
    const color = branchColor(h.name);
    const el = document.createElement('div');
    el.className = 'focus-end';
    el.style.top = `${h.tipRow * ROW_H}px`;
    el.style.setProperty('--fc', color);
    const other = h.beyond - h.cont.size - h.equiv.size;
    let contLabel = '';
    if (h.continuedBy.length) {
      const [first, ...rest] = h.continuedBy;
      const list = h.continuedBy.map((c) => (c.merged ? `gemergt in ${c.name}${c.merged.pr ? ` (PR #${c.merged.pr})` : ''}` : `${c.name} (+${c.added} Commits)`)).join(', ');
      const head = first.merged
        ? `⤵ gemergt in <b>${esc(first.name)}</b>${first.merged.pr ? ` · PR #${esc(first.merged.pr)}` : ''}`
        : `↗ weiter in <b>${esc(first.name)}</b> +${first.added}`;
      const jump = first.merged ? first.merged.hash : first.hash;
      contLabel = `<span class="fl-cont${first.merged ? ' merged' : ''}" data-jump="${esc(jump)}" title="Weiter in: ${esc(list)} – Klick springt ${first.merged ? 'zum Merge-Commit' : 'zur Spitze'}">${head}${rest.length ? ` · +${rest.length} weitere` : ''}</span>`;
    } else if (h.cont.size) {
      contLabel = `<span class="fl-cont">↗ ${h.cont.size} Commit${h.cont.size === 1 ? '' : 's'} bauen darauf auf</span>`;
    }
    el.innerHTML = `
      <div class="focus-line"></div>
      <span class="focus-label" title="Darüber: ${h.cont.size} Commit(s) bauen auf ${esc(h.name)} auf, ${other} weitere sind nicht enthalten${h.equiv.size ? `, ${h.equiv.size} bringen nichts Neues (gleicher Dateistand)` : ''}">
        ${contLabel}
        ${other ? `<span class="fl-up">▲ ${other} nicht enthalten</span>` : ''}
        ${h.equiv.size ? `<span class="fl-eq" title="Diese Commits ändern keine Dateien gegenüber Commits, die schon in ${esc(h.name)} stecken – z.B. der Merge-Commit eines GitHub-PRs">≡ ${equivLabel(h)} · inhaltlich enthalten</span>` : ''}
        <span class="fl-down">▼ Ende von <b>${esc(h.name)}</b> · ${esc(dtf.format(h.time))} (${esc(relTime(h.time))})</span>
        <button class="focus-close" title="Fokus aufheben (Esc)">${I('x')}</button></span>`;
    el.querySelector('.focus-close').addEventListener('click', (e) => {
      e.stopPropagation();
      clearHighlight();
    });
    el.querySelector('.fl-cont[data-jump]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToCommit(e.currentTarget.dataset.jump);
    });
    return el;
  }

  /**
   * Abzweig-Markierung: Linie oberhalb des Commits, an dem ein Branch aus einem
   * anderen entsteht – vom Knoten nach rechts, mit Label „X entsteht hier aus Y“.
   */
  function forkMarkerEl(i, gw) {
    const c = state.data.commits[i];
    const names = forksAt(c.hash);
    if (!names.length) return null;
    const x = Math.min(xOf(state.layout.rows[i].col), gw - 4);
    const el = document.createElement('div');
    el.className = 'fork-mark';
    el.style.top = `${i * ROW_H}px`;
    el.style.setProperty('--fc', branchColor(names[0]));
    el.style.setProperty('--fx', `${x}px`);
    const labels = names.map((n) => {
      const f = state.forks.get(n);
      return `<span class="fm-label" data-focus="${esc(n)}" style="--fc:${branchColor(n)}" title="„${esc(n)}“ zweigt bei ${short(c.hash)} von „${esc(f?.from)}“ ab · ${f?.ahead} Commit(s) seitdem – Klick: Branch fokussieren">⑂ <b>${esc(n)}</b> entsteht hier aus <b>${esc(f?.from)}</b><span class="fm-n">↑ ${f?.ahead}</span></span>`;
    });
    el.innerHTML = `<div class="fm-line"></div><div class="fm-labels" style="max-width:calc(100% - ${gw + 24}px)">${labels.join('')}</div>`;
    return el;
  }

  // ---------- Virtualisierte Darstellung ----------
  function layoutViewport() {
    const n = state.data?.commits.length || 0;
    const gw = graphWidth();
    els.spacer.style.height = `${n * ROW_H + 8 + TOP_PAD}px`;
    els.svg.setAttribute('width', gw);
    els.svg.setAttribute('height', n * ROW_H);
    els.svg.style.clipPath = `inset(0 0 0 0)`;
    els.hGraph.style.width = `${gw}px`;
  }

  function segPath(x1, y1, x2, y2) {
    if (x1 === x2) return `M${x1} ${y1}V${y2}`;
    const my = (y1 + y2) / 2;
    return `M${x1} ${y1}C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
  }

  function renderVisible() {
    const d = state.data;
    if (state.view === 'diagram') return window.Diagram?.render();
    if (!d) return;
    const L = state.layout;
    const n = d.commits.length;
    const top = els.viewport.scrollTop;
    const h = els.viewport.clientHeight;
    const start = Math.max(0, Math.floor(top / ROW_H) - OVERSCAN);
    const end = Math.min(n, Math.ceil((top + h) / ROW_H) + OVERSCAN);
    const gw = graphWidth();
    const maxX = gw - GRAPH_PAD / 2;
    const hl = state.highlight?.set;
    const cont = state.highlight?.cont;
    const equiv = state.highlight?.equiv;
    const inFocus = (hash) => hl.has(hash) || cont.has(hash) || equiv.has(hash);
    // Eine Linie gehört zum fokussierten Branch (oder seiner Fortsetzung), wenn einer ihrer Kind-Commits dazugehört
    const outOfFocus = (froms) => hl && !(froms || []).some((f) => inFocus(d.commits[f].hash));

    // --- Linien, je Farbe zu einem Pfad gebündelt ---
    const byColor = new Map();
    const dimByColor = new Map();
    const tails = [];
    const startSeg = Math.max(0, start - 1);
    for (let i = startSeg; i < end; i++) {
      const r = L.rows[i];
      const y1 = yOf(i);
      for (const s of r.segments) {
        const x1 = xOf(s.x1), x2 = xOf(s.x2);
        if (x1 > maxX && x2 > maxX) continue;
        if (s.tail) { tails.push({ d: `M${x2} ${y1}V${y1 + ROW_H * 0.7}`, c: s.color, dim: outOfFocus(s.froms) }); continue; }
        const map = outOfFocus(s.froms) ? dimByColor : byColor;
        const key = s.color;
        map.set(key, (map.get(key) || '') + segPath(x1, y1, x2, y1 + ROW_H));
      }
      for (const st of r.stubs) {
        tails.push({ d: `M${xOf(r.col)} ${y1}V${y1 + ROW_H * 0.75}`, c: st.color, dim: outOfFocus(st.froms) });
      }
    }

    let svg = '';
    for (const [c, dPath] of dimByColor) svg += `<path d="${dPath}" stroke="${colorOf(c)}" stroke-width="2" fill="none" opacity="0.18" stroke-dasharray="4 3"/>`;
    const strong = hl ? 3 : 2; // im Fokus: Linien des Branches kräftiger
    for (const [c, dPath] of byColor) svg += `<path d="${dPath}" stroke="${colorOf(c)}" stroke-width="${strong}" fill="none" stroke-linecap="round"/>`;
    for (const t of tails) svg += `<path d="${t.d}" stroke="${colorOf(t.c)}" stroke-width="2" fill="none" stroke-dasharray="2 3" opacity="${t.dim ? 0.15 : 0.6}"/>`;

    // --- Knoten ---
    for (let i = start; i < end; i++) {
      const r = L.rows[i];
      const c = d.commits[i];
      const x = xOf(r.col);
      if (x > maxX) continue;
      const y = yOf(i);
      const col = colorOf(r.color);
      const op = hl && !inFocus(c.hash) ? ' opacity="0.3"' : '';
      const k = NODE_R / 5; // Knotengröße (kleiner im Kompaktmodus)
      // Fortsetzung des fokussierten Branches: farbiger Ring
      if (cont?.has(c.hash)) svg += `<circle cx="${x}" cy="${y}" r="${8.5 * k}" fill="${CONT_COLOR}" fill-opacity="0.18" stroke="${CONT_COLOR}" stroke-width="1.8"/>`;
      const isHead = c.refs.some((x) => x.type === 'head');
      if (isHead) svg += `<circle cx="${x}" cy="${y}" r="${8.5 * k}" fill="none" stroke="#ffffff" stroke-width="1.5"${op}/>`;
      if (r.merge) svg += `<circle cx="${x}" cy="${y}" r="${4.5 * k}" fill="#0f1117" stroke="${col}" stroke-width="2.2"${op}/>`;
      else svg += `<circle cx="${x}" cy="${y}" r="${(isHead ? 5.5 : 5) * k}" fill="${col}" stroke="#0f1117" stroke-width="2"${op}/>`;
      const forked = forksAt(c.hash);
      if (forked.length) {
        // Abzweigpunkt: gestrichelter Ring in der Farbe des abzweigenden Branches
        svg += `<circle cx="${x}" cy="${y}" r="${9 * k}" fill="none" stroke="${branchColor(forked[0])}" stroke-width="1.6" stroke-dasharray="3 2"${op}/>`;
      }
      if (i === state.selected) svg += `<circle cx="${x}" cy="${y}" r="${11.5 * k}" fill="none" stroke="${col}" stroke-width="1" opacity="0.8"/>`;
    }
    els.svg.innerHTML = svg;

    // --- Zeilen ---
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.appendChild(rowEl(i, gw));
    for (let i = start; i < end; i++) {
      if (state.highlight?.tipRow === i) continue; // dort sitzt schon die Fokus-Linie
      if (state.highlight?.origin.length && state.rowByHash.get(state.highlight.origin[0].at) === i) continue; // dort sitzt die Anfangs-Linie
      const fm = forkMarkerEl(i, gw);
      if (fm) frag.appendChild(fm);
    }
    const marker = focusMarkerEl();
    if (marker) frag.appendChild(marker);
    const startMarker = focusStartEl();
    if (startMarker) frag.appendChild(startMarker);
    els.rows.replaceChildren(frag);
  }

  function rowEl(i, gw) {
    const d = state.data;
    const c = d.commits[i];
    const r = state.layout.rows[i];
    const color = colorOf(r.color);
    const div = document.createElement('div');
    let cls = 'row';
    if (i === state.selected) cls += ' selected';
    if (r.merge) cls += ' merge';
    const hl = state.highlight;
    if (hl?.cont.has(c.hash)) cls += ' continued';
    else if (hl?.equiv.has(c.hash)) cls += ' equiv';
    else if (hl && !hl.set.has(c.hash)) cls += hl.tipRow != null && i < hl.tipRow ? ' dim beyond' : ' dim';
    if (hl && i === hl.tipRow) cls += ' focus-tip';
    if (state.matches?.has(i)) cls += ' match';
    div.className = cls;
    div.style.top = `${i * ROW_H}px`;
    div.dataset.row = i;

    const refs = refChips(c.refs, color, r.lane || state.owner.get(c.hash)?.name);

    const forkBadges = forksAt(c.hash)
      .map((n) => {
        const f = state.forks.get(n);
        const bc = branchColor(n);
        return `<span class="ref fork" style="color:${bc};border-color:${bc}" title="Hier ist „${esc(n)}“ von „${esc(f?.from)}“ abgezweigt (${f?.ahead} Commit(s) seitdem)">⑂ ${esc(n)}</span>`;
      })
      .join('');
    const g = state.ghosts.get(c.hash);
    // Gelöschte Branches nur zeigen, wenn eingeblendet (standardmäßig ausgeblendet)
    const ghost = g && deletedShown(g.name)
      ? `<span class="ref ghost" data-deleted="${esc(g.name)}" style="color:${color};border-color:${color}" title="Gelöschter Branch „${esc(g.name)}“ – ${g.logged ? `über die App gelöscht (${g.logged.remote ? `auf ${esc(g.logged.remote)}` : 'lokal'}), dies war sein letzter Stand` : `${g.pr ? `über PR #${esc(g.pr)}` : 'per Merge'} (${short(g.merge)}) eingeflossen. Der Name stammt aus der Merge-Nachricht`}. Klick: Branch fokussieren">⌀ ${esc(g.name)} <span class="ghost-tag">gelöscht</span></span>`
      : '';
    const hidden = c.hidden ? `<span class="hidden-count" title="${c.hidden} Commit(s) dazwischen ausgeblendet">⋯ ${c.hidden}</span>` : '';
    const empty = c.emptyOf
      ? hl?.equiv.has(c.hash)
        ? `<span class="empty-badge strong" title="Bringt nichts Neues – der Dateistand steckt schon in ${esc(hl.name)}">≡ inhaltlich in ${esc(hl.name)}</span>`
        : `<span class="empty-badge" title="Dateistand identisch mit ${short(c.emptyOf)} – ${c.parents.length > 1 ? 'dieser Merge' : 'dieser Commit'} ändert keine Dateien">≡ leer</span>`
      : '';
    const own = state.owner.get(c.hash);
    if (state.view === 'graph') div.title = `${c.subject}\n${short(c.hash)} · ${c.author} · ${dtf.format(c.time)}${own ? `\nBranch: ${own.name}${own.deleted ? ' (gelöscht)' : ''}` : ''}`;
    const laneTitle = own ? ` title="Spur: ${esc(own.name)}${own.deleted ? ' (Branch gelöscht)' : ''}"` : '';

    div.innerHTML = `
      <div class="c-graph" style="width:${gw}px"${laneTitle}></div>
      <div class="c-msg">${refs}${ghost}${forkBadges}<span class="subject" title="${esc(c.subject)}">${esc(c.subject)}</span>${empty}${hidden}</div>
      <div class="c-author" title="${esc(c.author)} <${esc(c.email)}>">${esc(c.author)}</div>
      <div class="c-date" title="${esc(dtf.format(c.time))}">${esc(relTime(c.time))}</div>
      <div class="c-hash">${short(c.hash)}</div>`;
    return div;
  }

  /**
   * Branch-Labels einer Zeile. Ein lokaler Branch und sein gleichnamiger
   * Remote-Branch auf demselben Commit werden zu einem Label zusammengefasst.
   * Im Kompaktmodus werden weitere Labels hinter „+N“ versteckt.
   */
  function refChips(rawRefs, color, laneName) {
    const showRemotes = els.remotes.checked;
    const locals = new Set(rawRefs.filter((x) => x.type === 'local').map((x) => x.name));
    const synced = new Map(); // lokaler Name -> Remote-Namen
    const items = [];
    for (const x of rawRefs) {
      if (x.type === 'remote') {
        if (!showRemotes) continue;
        const localName = x.name.replace(/^[^/]+\//, '');
        if (locals.has(localName)) {
          if (!synced.has(localName)) synced.set(localName, []);
          synced.get(localName).push(x.name);
          continue;
        }
      }
      if (x.type === 'head' && !x.detached) continue;
      items.push(x);
    }
    // Branch der Spur und aktueller Branch zuerst
    const prio = (x) => (x.current ? 0 : x.name === laneName || x.name?.replace(/^[^/]+\//, '') === laneName ? 1 : x.type === 'local' ? 2 : x.type === 'tag' ? 3 : 4);
    items.sort((a, b) => prio(a) - prio(b));

    const chip = (x) => {
      if (x.type === 'head') return '<span class="ref head" title="HEAD (detached)">HEAD</span>';
      const bc = customColor(x.name) || color;
      if (x.type === 'local') {
        const rem = synced.get(x.name);
        const title = `${x.current ? 'Aktueller Branch: ' : 'Branch: '}${x.name}${rem ? `\nGleicher Stand auf: ${rem.join(', ')}` : ''} – Klick: Branch fokussieren`;
        return `<span class="ref local${x.current ? ' current' : ''}" data-focus="${esc(x.name)}" style="background:${bc}" title="${esc(title)}">${x.current ? '⎇ ' : ''}${esc(x.name)}${rem ? ' <span class="ref-cloud">☁</span>' : ''}</span>`;
      }
      if (x.type === 'remote') return `<span class="ref remote" data-focus="${esc(x.name)}" style="color:${bc};border-color:${bc}" title="Remote-Branch ${esc(x.name)} – Klick: Branch fokussieren">☁ ${esc(x.name)}</span>`;
      if (x.type === 'tag') return `<span class="ref tag" title="Tag: ${esc(x.name)}">${I('tag')}${esc(x.name)}</span>`;
      return '';
    };

    if (!els.compact.checked || items.length <= MAX_REFS_COMPACT + 1) return items.map(chip).join('');
    const shown = items.slice(0, MAX_REFS_COMPACT);
    const hidden = items.slice(MAX_REFS_COMPACT);
    const more = hidden.map((x) => (x.type === 'head' ? 'HEAD' : x.name)).join('\n');
    return shown.map(chip).join('') + `<span class="ref more" title="${esc(more)}">+${hidden.length}</span>`;
  }

  // ---------- Auswahl & Details ----------
  function selectRow(i, { center = false } = {}) {
    const d = state.data;
    if (!d || i < 0 || i >= d.commits.length) return;
    state.selected = i;
    const vp = els.viewport;
    const y = i * ROW_H + TOP_PAD;
    if (center) vp.scrollTop = Math.max(0, y - vp.clientHeight / 2 + ROW_H / 2);
    else if (y < vp.scrollTop) vp.scrollTop = y;
    else if (y + ROW_H > vp.scrollTop + vp.clientHeight) vp.scrollTop = y + ROW_H - vp.clientHeight;
    if (state.view === 'diagram') window.Diagram?.reveal(i, center);
    renderVisible();
    showDetails(d.commits[i]);
  }

  let detailsToken = 0;

  /** Farbiger Branch-Chip (Klick: Branch fokussieren). */
  function branchChip(name, prefix = '') {
    const b = state.data.branches.find((x) => x.name === name);
    const icon = prefix || (b?.remote ? '☁ ' : '⎇ ');
    return `<span class="d-chip bchip" data-branch="${esc(name)}" style="--bc:${branchColor(name)}" title="${esc(name)} – Klick: Branch fokussieren">${icon}${esc(name)}</span>`;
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

  function setDetailsTab(tab) {
    state.detailsTab = tab;
    localStorage.setItem('detailsTab', tab);
    document.querySelectorAll('#details-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    els.detailsBody.querySelectorAll('.d-tab').forEach((t) => t.classList.toggle('hidden', t.dataset.tab !== tab));
  }

  // ---------- Detail-Tab „Historie“ ----------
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
    const by = state.allByHash.size ? state.allByHash : new Map(state.data.commits.map((x) => [x.hash, x]));
    const start = by.get(c.hash) || c;
    const out = [];
    let cut = false; // Historie reicht über die geladenen Commits hinaus
    if (mode === 'line') {
      const seen = new Set();
      for (let cur = start; cur && !seen.has(cur.hash); cur = by.get(cur.parents[0])) {
        seen.add(cur.hash);
        out.push(cur);
        if (cur.parents[0] && !by.has(cur.parents[0])) cut = true;
      }
      return { list: out, cut };
    }
    const seen = new Set();
    const stack = [start.hash];
    while (stack.length) {
      const h = stack.pop();
      if (seen.has(h)) continue;
      seen.add(h);
      const x = by.get(h);
      if (!x) { cut = true; continue; }
      out.push(x);
      for (const p of x.parents) stack.push(p);
    }
    out.sort((a, b) => b.time - a.time);
    return { list: out, cut };
  }

  function mountHistory(c) {
    const box = $('d-history');
    if (!box) return;
    const btn = document.querySelector('#details-tabs [data-tab="history"]');
    let shown = 200;
    const render = () => {
      const { list, cut } = historyOf(c, historyPrefs.mode);
      btn.textContent = `Historie (${list.length.toLocaleString('de-DE')})`;
      const items = historyPrefs.order === 'asc' ? list.slice().reverse() : list;
      const lineMode = historyPrefs.mode === 'line';
      let prevOwner;
      const rows = items.slice(0, shown).map((x) => {
        const own = state.owner.get(x.hash);
        const name = own?.name || null;
        const color = name ? branchColor(name) : '#8b93a7';
        let head = '';
        // In der Branch-Linie: Wechsel des Branches als Zwischenüberschrift
        if (lineMode && name !== prevOwner) {
          head = `<div class="h-group" style="--bc:${color}">${name ? `${branchChip(name, own.deleted ? '⌀ ' : '')}${own.deleted ? ' <span class="muted">gelöscht</span>' : ''}` : '<span class="muted">ohne Branch</span>'}</div>`;
          prevOwner = name;
        }
        const merge = x.parents.length > 1;
        return `${head}<div class="h-item${x.hash === c.hash ? ' current' : ''}${state.rowByHash.has(x.hash) ? '' : ' off'}" data-hash="${esc(x.hash)}" style="--bc:${color}" title="${esc(x.subject)}\n${esc(x.hash)}">
          <span class="h-dot${merge ? ' merge' : ''}"></span>
          <span class="h-main"><span class="h-subj">${esc(x.subject)}</span>
            <span class="h-meta"><span class="mono">${short(x.hash)}</span> · ${esc(x.author)} · <span title="${esc(relTime(x.time))}">${esc(dtf.format(x.time))}</span>${!lineMode && name ? ` · <span class="h-owner">${esc(name)}</span>` : ''}</span></span>
        </div>`;
      }).join('');
      const more = items.length > shown
        ? `<button class="btn small h-more">Weitere ${Math.min(500, items.length - shown).toLocaleString('de-DE')} von ${(items.length - shown).toLocaleString('de-DE')} anzeigen</button>` : '';
      const note = cut
        ? `<p class="muted small">Ältere Commits sind nicht geladen – erhöhe oben das Limit (${els.limit.value}).</p>` : '';
      box.innerHTML = `
        <div class="h-bar">
          <div class="segmented" title="Welche Commits">
            <button data-mode="line" class="${lineMode ? 'active' : ''}" title="Nur über die ersten Eltern: der Weg dieses Branches zurück bis zum Ursprung">Branch-Linie</button>
            <button data-mode="all" class="${lineMode ? '' : 'active'}" title="Alle Vorfahren, auch Commits, die hineingemergt wurden">Alle Vorfahren</button>
          </div>
          <button class="btn small h-order" title="Sortierung umkehren">${historyPrefs.order === 'asc' ? '↑ Älteste zuerst' : '↓ Neueste zuerst'}</button>
        </div>
        <div class="h-list">${rows}</div>${more}${note}`;
      box.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
        historyPrefs.mode = b.dataset.mode;
        localStorage.setItem('historyPrefs', JSON.stringify(historyPrefs));
        shown = 200;
        render();
      }));
      box.querySelector('.h-order').addEventListener('click', () => {
        historyPrefs.order = historyPrefs.order === 'asc' ? 'desc' : 'asc';
        localStorage.setItem('historyPrefs', JSON.stringify(historyPrefs));
        render();
      });
      box.querySelector('.h-more')?.addEventListener('click', () => { shown += 500; render(); });
      // Klick auf einen Eintrag springt zum Commit (data-hash), die Details bleiben auf „Historie“
      bindDetailLinks(box.querySelector('.h-list'));
    };
    render();
  }

  /** Karte „Commit liegt auf Branch …“ – farbig hinterlegt in der Farbe des Branches. */
  function ownerCardHtml(c) {
    const own = state.owner.get(c.hash);
    const d = state.data;
    if (!own) {
      return `<div class="d-owner" style="--bc:#8b93a7">
        <div class="d-owner-label">Commit liegt auf</div>
        <div class="d-owner-name muted">keinem erkennbaren Branch</div>
        <div class="d-owner-sub" id="d-also"></div>
        ${ownerActions(c, null)}
      </div>`;
    }
    const row = state.rowByHash.get(c.hash);
    const color = customColor(own.name) || (row != null ? colorOf(state.layout.rows[row].color) : '#8b93a7');
    const b = d.branches.find((x) => x.name === own.name);
    const sub = [];
    if (b) {
      const depth = depthBelowTip(b.hash, c.hash);
      if (depth === 0) sub.push('<b>neuester Commit</b> (Spitze des Branches)');
      else if (depth != null) sub.push(`${depth} Commit${depth === 1 ? '' : 's'} unter der Spitze`);
      else sub.push('über einen Merge enthalten');
      const f = state.forks.get(b.name);
      if (f?.from) sub.push(`abgezweigt von ${branchChip(f.from)} bei <a class="link mono" data-hash="${esc(f.at)}">${short(f.at)}</a>`);
      else if (f?.root) sub.push('Hauptbranch');
      if (!b.remote && b.name === d.head) sub.push('<span class="badge head">ausgecheckt</span>');
    }
    if (own.deleted) {
      sub.push(`<span class="badge gone" title="Der Name stammt aus der Merge-Nachricht">gelöscht</span>${own.merge ? ` ${own.pr ? `über PR #${esc(own.pr)}` : 'gemergt'} in <a class="link mono" data-hash="${esc(own.merge)}">${short(own.merge)}</a>` : ''}`);
    }
    return `<div class="d-owner" style="--bc:${color}">
      <div class="d-owner-label">Commit liegt auf Branch</div>
      <div class="d-owner-name"><span class="d-owner-chip"${b ? ` data-branch="${esc(b.name)}"` : ''}>${b?.remote ? '☁' : '⎇'} ${esc(own.name)}</span></div>
      <div class="d-owner-sub">${sub.join(' · ')}</div>
      <div class="d-owner-sub" id="d-also"><span class="muted">Lade, in welchen Branches er noch steckt…</span></div>
      ${ownerActions(c, own.deleted ? null : b)}
    </div>`;
  }

  // Branch-Aktionen (PR, Farbe, Löschen) sitzen in der Seitenleiste; hier nur „Branch ab diesem Commit“
  function ownerActions() {
    return `<div class="d-actions">
      <button class="btn small" data-act="new-branch" title="Neuen Branch ab diesem Commit erstellen">${I('branch')}Branch von hier erstellen</button>
    </div>`;
  }

  function bindDetailLinks(root) {
    root.querySelectorAll('[data-hash]:not([data-bound])').forEach((a) => {
      a.dataset.bound = '1';
      a.addEventListener('click', () => jumpToCommit(a.dataset.hash));
    });
    root.querySelectorAll('[data-branch]:not([data-bound])').forEach((chip) => {
      chip.dataset.bound = '1';
      chip.addEventListener('click', () => {
        const b = state.data.branches.find((x) => x.name === chip.dataset.branch);
        if (b) toggleHighlight(b);
      });
    });
  }

  async function showDetails(c) {
    // Im Graph ausgeblendete Eltern (gelöschte Branches) hier trotzdem nennen
    if (c.realParents) c = { ...c, parents: c.realParents };
    const token = ++detailsToken;
    els.details.classList.remove('hidden');
    const parents = c.parents
      .map((p, i) => `<a class="link mono" data-hash="${esc(p)}">${short(p)}</a>${c.parents.length > 1 ? ` <span class="muted">(${i === 0 ? 'Ziel' : 'Quelle'})</span>` : ''}`)
      .join(', ') || '<span class="muted">– (Root-Commit)</span>';
    const refs = c.refs.filter((r) => r.name).map((r) => (r.type === 'tag' ? `<span class="d-chip">${I('tag')}${esc(r.name)}</span>` : branchChip(r.name))).join('');
    // Abzweig-Infos: Branches, die hier abzweigen, und woher die Branches auf diesem Commit kommen
    const forkLines = [];
    for (const n of forksAt(c.hash)) {
      const f = state.forks.get(n);
      forkLines.push(`<div class="d-fork" style="--bc:${branchColor(n)}"><span class="d-fork-icon">⑂</span><span>${branchChip(n)} zweigt hier von ${branchChip(f.from)} ab · ${f.ahead} Commit${f.ahead === 1 ? '' : 's'} seitdem</span></div>`);
    }
    for (const r of c.refs) {
      if (r.type !== 'local' && r.type !== 'remote') continue;
      const f = state.forks.get(r.name);
      if (f?.from) {
        forkLines.push(`<div class="d-fork" style="--bc:${branchColor(r.name)}"><span class="d-fork-icon">↰</span><span>${branchChip(r.name)} wurde von ${branchChip(f.from)} bei <a class="link mono" data-hash="${esc(f.at)}">${short(f.at)}</a> abgezweigt · ${f.ahead} Commit${f.ahead === 1 ? '' : 's'} seitdem</span></div>`);
      } else if (f?.root) {
        forkLines.push(`<div class="d-fork" style="--bc:${branchColor(r.name)}"><span class="d-fork-icon">★</span><span>${branchChip(r.name)} ist ein Hauptbranch</span></div>`);
      }
    }
    const mergeHtml = (c.parents.length > 1 ? mergeFlowHtml(c) : '') + splitFlowHtml(c);

    els.detailsBody.innerHTML = `
      <div class="d-tab" data-tab="overview">
        <p class="d-subject">${esc(c.subject)}</p>
        ${ownerCardHtml(c)}
        <div id="d-body-slot"></div>
        ${mergeHtml}
        <dl class="d-grid">
          <dt>Commit</dt><dd class="mono"><a class="link" id="d-copy" title="Hash kopieren">${esc(c.hash)}</a></dd>
          <dt>Autor</dt><dd>${esc(c.author)} <span class="muted">&lt;${esc(c.email)}&gt;</span></dd>
          <dt>Datum</dt><dd>${esc(dtf.format(c.time))} <span class="muted">(${esc(relTime(c.time))})</span></dd>
          <dt>Eltern</dt><dd>${parents}${c.emptyOf ? ` <span class="empty-badge" title="Dateistand identisch mit ${short(c.emptyOf)}">≡ ${c.parents.length > 1 ? 'leerer Merge' : 'leer'}</span>` : ''}</dd>
        </dl>
        ${c.emptyOf ? `<div class="d-note">≡ ${c.parents.length > 1 ? 'Dieser Merge' : 'Dieser Commit'} ändert keine Dateien: der Stand ist identisch mit <a class="link mono" data-hash="${esc(c.emptyOf)}">${short(c.emptyOf)}</a>. Branches, die ${short(c.emptyOf)} enthalten, sind inhaltlich auf demselben Stand.</div>` : ''}
        ${refs ? `<div class="d-section-title">Zeigt hierauf</div><div class="d-chips">${refs}</div>` : ''}
        <div class="d-section-title">Vergleich mit Branch</div>
        <div id="d-compare" class="cmp"></div>
      </div>
      <div class="d-tab" data-tab="files">
        <div class="d-section-title">Geänderte Dateien</div>
        <div id="d-stat" class="d-stat muted">Lade…</div>
        <div class="d-section-title">Enthalten in Branches</div>
        <div id="d-contains" class="d-chips"><span class="muted">Lade…</span></div>
        <div class="d-section-title">Abzweigungen</div>
        ${forkLines.length ? forkLines.join('') : '<p class="muted small">An diesem Commit zweigt kein Branch ab.</p>'}
      </div>
      <div class="d-tab" data-tab="history" id="d-history"></div>`;
    setDetailsTab(state.detailsTab);
    mountHistory(c);
    const filesTabBtn = document.querySelector('#details-tabs [data-tab="files"]');
    filesTabBtn.textContent = 'Dateien & Branches';

    mountCompare(c);
    bindDetailLinks(els.detailsBody);
    $('d-copy').addEventListener('click', () => {
      navigator.clipboard.writeText(c.hash);
      toast('Commit-Hash kopiert');
    });
    const own = state.owner.get(c.hash);
    els.detailsBody.querySelector('.d-owner [data-act="new-branch"]')
      ?.addEventListener('click', () => window.Branches?.create({ start: c.hash, startLabel: short(c.hash) }));

    try {
      const info = await window.api.commit(state.repo, c.hash);
      if (token !== detailsToken) return;
      const body = info.body.split('\n').slice(1).join('\n').trim();
      if (body) $('d-body-slot').innerHTML = `<p class="d-body">${esc(body)}</p>`;
      const hiddenNames = new Set((state.data.hiddenBranches || []).map((b) => b.name));
      const list = info.containedIn.filter((n) => !hiddenNames.has(n));
      const local = list.filter((n) => !state.data.branches.find((b) => b.name === n)?.remote);
      const remote = list.filter((n) => state.data.branches.find((b) => b.name === n)?.remote);
      const cont = $('d-contains');
      const chips = (names) => names.slice(0, 60).map((n) => branchChip(n)).join('') + (names.length > 60 ? `<span class="muted">+${names.length - 60} weitere</span>` : '');
      cont.innerHTML = list.length
        ? `${local.length ? `<div class="d-sub-title">Lokal (${local.length})</div>${chips(local)}` : ''}${remote.length ? `<div class="d-sub-title">Remote (${remote.length})</div>${chips(remote)}` : ''}`
        : '<span class="muted">In keinem Branch (z.B. nur über Tag erreichbar)</span>';
      const also = $('d-also');
      if (also) {
        const others = list.filter((n) => n !== own?.name);
        also.innerHTML = others.length
          ? `Auch enthalten in ${others.slice(0, 4).map((n) => branchChip(n)).join(' ')}${others.length > 4 ? ` <a class="link" data-goto="files">+${others.length - 4} weitere</a>` : ''}`
          : list.length ? '<span class="muted">Nur in diesem Branch enthalten</span>' : '';
        also.querySelector('[data-goto]')?.addEventListener('click', () => setDetailsTab('files'));
      }
      const stat = $('d-stat');
      stat.textContent = info.stat || 'Keine Dateiänderungen';
      stat.classList.toggle('muted', !info.stat);
      const nFiles = /(\d+) files? changed/.exec(info.stat || '')?.[1];
      filesTabBtn.textContent = `Dateien & Branches${nFiles ? ` (${nFiles})` : ''}`;
      bindDetailLinks(els.detailsBody);
    } catch (err) {
      if (token === detailsToken) $('d-stat').textContent = cleanErr(err);
    }
  }

  /**
   * Merge-Richtung als Kasten: Quelle(n) → Ziel.
   * Ziel = erster Elternteil (der Branch, auf dem gemergt wurde), Quelle = weitere Eltern.
   * Namen kommen aus der Merge-Nachricht, sonst aus der Spur-Zuordnung.
   */
  function mergeFlowHtml(c) {
    const info = parseMergeSubject(c.subject);
    const ownerName = (h) => state.owner.get(h)?.name;
    const laneColor = (h) => {
      const r = state.rowByHash.get(h);
      return r != null ? colorOf(state.layout.rows[r]?.color ?? 0) : '#8b93a7';
    };
    const brs = state.data.branches;
    const findBranch = (n) => brs.find((b) => b.name === n) || brs.find((b) => plainName(b) === n && !b.remote) || brs.find((b) => plainName(b) === n);
    const side = (name, hash, extra = '') => {
      const b = name ? findBranch(name) : null;
      const label = name || short(hash);
      return `<div class="mf-side">
        <span class="mf-branch" style="--c:${laneColor(hash)}"${b ? ` data-branch="${esc(b.name)}"` : ''} title="${esc(label)}">⎇ ${esc(label)}</span>
        <span class="mf-sub"><a class="link mono" data-hash="${esc(hash)}">${short(hash)}</a>${name && !b ? ' <span class="badge gone">gelöscht</span>' : ''}${extra}</span>
      </div>`;
    };

    const [p1, ...rest] = c.parents;
    const into = info?.into || ownerName(c.hash) || ownerName(p1);
    // Commits, die der Merge neu hineinbringt (nur im geladenen Bereich gezählt)
    const base = ancestors(state.data.commits, p1);
    const sources = rest.map((p, i) => {
      const from = (i === 0 && info?.from) || ownerName(p);
      let n = 0;
      for (const h of ancestors(state.data.commits, p)) if (!base.has(h)) n++;
      const count = ` <span class="muted">· ${n ? `${n} Commit${n === 1 ? '' : 's'}` : 'nichts Neues'}</span>`;
      return side(from, p, count);
    });
    const via = info?.pr ? `PR #${esc(info.pr)}` : 'gemergt';
    return `<div class="d-merge">
      <div class="mf-col">${sources.join('')}</div>
      <div class="mf-arrow"><span>${via}</span><div class="mf-line"></div></div>
      <div class="mf-col mf-into">${side(into, p1)}</div>
    </div>`;
  }

  /**
   * Gegenstück zur Merge-Karte: An diesem Commit teilt sich die Historie.
   * Links der Branch des Commits, rechts alle Branches, die direkt auf ihm aufbauen
   * (Kinder, deren erster Elternteil dieser Commit ist) – inkl. gelöschter Branches.
   * Gibt es nur eine Fortsetzung, erscheint die Karte, wenn sie auf einem anderen Branch liegt.
   */
  function splitFlowHtml(c) {
    const all = [...state.allByHash.values()];
    const kids = all.filter((k) => k.parents[0] === c.hash);
    if (!kids.length) return '';
    const laneColor = (h, name) => {
      const r = state.rowByHash.get(h);
      return customColor(name) || (r != null ? colorOf(state.layout.rows[r]?.color ?? 0) : name ? branchColor(name) : '#8b93a7');
    };
    const brs = state.data.branches;
    const own = state.owner.get(c.hash);
    const base = ancestors(all, c.hash);
    const pill = (name, hash, b) => {
      const label = name || short(hash);
      return `<span class="mf-branch" style="--c:${laneColor(hash, name)}"${b ? ` data-branch="${esc(b.name)}"` : ''} title="${esc(label)}">⎇ ${esc(label)}</span>`;
    };

    const seen = new Set();
    const targets = [];
    for (const k of kids) {
      const o = state.owner.get(k.hash);
      const name = o?.name || null;
      if (name && seen.has(name)) continue;
      if (name) seen.add(name);
      const b = name ? brs.find((x) => x.name === name) : null;
      const tip = b?.hash || (name && state.deleted.get(name)?.hash) || k.hash;
      let n = 0;
      for (const h of ancestors(all, tip)) if (!base.has(h)) n++;
      const cont = !!own && name === own.name;
      targets.push({ cont, name, b, html: `<div class="mf-side">
        ${pill(name, k.hash, b)}
        <span class="mf-sub">${cont ? '<span class="muted">führt fort ·</span> ' : ''}<a class="link mono" data-hash="${esc(k.hash)}">${short(k.hash)}</a>${o?.deleted || (name && !b) ? ' <span class="badge gone">gelöscht</span>' : ''} <span class="muted">· ${n} Commit${n === 1 ? '' : 's'}</span></span>
      </div>` });
    }
    const ownB = own ? brs.find((x) => x.name === own.name) : null;
    if (targets.length < 2) {
      // Normale Fortsetzung auf demselben Branch (auch lokal/Remote) braucht keine Karte
      const [t] = targets;
      const plain = (name, b) => (b ? plainName(b) : name);
      if (!own || !t.name || plain(t.name, t.b) === plain(own.name, ownB)) return '';
    }
    targets.sort((a, b) => b.cont - a.cont);
    return `<div class="d-merge d-split">
      <div class="mf-col"><div class="mf-side">${pill(own?.name, c.hash, ownB)}<span class="mf-sub"><a class="link mono" data-hash="${esc(c.hash)}">${short(c.hash)}</a>${own?.deleted ? ' <span class="badge gone">gelöscht</span>' : ''}</span></div></div>
      <div class="mf-arrow"><span>${targets.length > 1 ? `teilt sich in ${targets.length}` : 'geht weiter in'}</span><div class="mf-line"></div></div>
      <div class="mf-col mf-into">${targets.map((t) => t.html).join('')}</div>
    </div>`;
  }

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

    window.Compare.mount($('d-compare'), {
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
      onWide: () => {
        els.details.classList.toggle('wide');
        localStorage.setItem('detailsWide', els.details.classList.contains('wide') ? '1' : '');
        renderVisible();
      },
      onSwap: (_target, targetHash) => {
        compareTarget(baseLabel);
        jumpToCommit(targetHash);
      },
    });
  }

  // ---------- Suche ----------
  function applySearch(jump) {
    const q = els.search.value.trim().toLowerCase();
    if (!q || !state.data) {
      state.matches = null;
      return;
    }
    const matches = new Set();
    state.data.commits.forEach((c, i) => {
      if (
        c.subject.toLowerCase().includes(q) ||
        c.hash.startsWith(q) ||
        c.author.toLowerCase().includes(q) ||
        c.refs.some((r) => r.name && r.name.toLowerCase().includes(q))
      ) matches.add(i);
    });
    state.matches = matches;
    if (jump) {
      if (!matches.size) { toast('Keine Treffer'); renderVisible(); return; }
      const sorted = [...matches].sort((a, b) => a - b);
      const next = sorted.find((i) => i > state.selected) ?? sorted[0];
      selectRow(next, { center: true });
      els.statusLeft.textContent = `Treffer ${sorted.indexOf(next) + 1} von ${sorted.length}`;
    } else {
      renderVisible();
    }
  }

  // ---------- Events ----------
  els.viewport.addEventListener('scroll', () => requestAnimationFrame(renderVisible), { passive: true });
  window.addEventListener('resize', () => renderVisible());

  els.rows.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-focus]');
    if (pill) {
      const b = state.data?.branches.find((x) => x.name === pill.dataset.focus);
      if (b) toggleHighlight(b);
    }
    const ghostPill = e.target.closest('[data-deleted]');
    if (ghostPill) {
      const d = state.deleted.get(ghostPill.dataset.deleted);
      if (d) toggleHighlight(d);
    }
    const row = e.target.closest('.row');
    if (row) selectRow(Number(row.dataset.row));
  });

  $('btn-close-details').addEventListener('click', () => {
    els.details.classList.add('hidden');
    state.selected = -1;
    renderVisible();
  });

  $('btn-add').addEventListener('click', async () => {
    const res = await window.api.addRepo();
    if (res.error) return toast(res.error, true);
    if (res.repos) state.repos = res.repos;
    renderRepos();
    if (res.added?.[0]) openRepo(res.added[0]);
  });

  $('btn-scan').addEventListener('click', async () => {
    toast('Durchsuche Ordner…');
    const res = await window.api.scanRepos();
    if (res.repos) state.repos = res.repos;
    renderRepos();
    if (res.found != null) toast(`${res.found} Repositories gefunden, ${res.added.length} neu hinzugefügt`);
  });

  // ---------- Ansicht: Liste / nur Graph ----------
  function setView(view, { keepPosition = true } = {}) {
    const anchor = keepPosition ? els.viewport.scrollTop / ROW_H : 0;
    state.view = view;
    applyDensity();
    document.body.classList.toggle('graph-mode', view === 'graph');
    document.body.classList.toggle('diagram-mode', view === 'diagram');
    $('diagram').classList.toggle('hidden', view !== 'diagram');
    if (view === 'diagram') window.Diagram?.show();
    els.viewBtns.forEach((b) => b.classList.toggle('active', b.dataset.view === view));
    savePrefs();
    if (!state.data) return;
    layoutViewport();
    els.viewport.scrollTop = anchor * ROW_H;
    renderVisible();
  }

  function savePrefs() {
    localStorage.setItem('prefs', JSON.stringify({
      view: state.view, simplify: els.simplify.checked, content: els.content.checked, remotes: els.remotes.checked, limit: els.limit.value,
    }));
  }

  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem('prefs') || '{}');
      if (typeof p.simplify === 'boolean') els.simplify.checked = p.simplify;
      if (typeof p.content === 'boolean') els.content.checked = p.content;
      if (typeof p.remotes === 'boolean') els.remotes.checked = p.remotes;
      if (p.limit && [...els.limit.options].some((o) => o.value === p.limit)) els.limit.value = p.limit;
      setView(['graph', 'diagram'].includes(p.view) ? p.view : 'list', { keepPosition: false });
    } catch {
      setView('list', { keepPosition: false });
    }
  }

  els.viewBtns.forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

  els.refresh.addEventListener('click', () => loadGraph());
  [els.simplify, els.content, els.remotes, els.limit].forEach((el) =>
    el.addEventListener('change', () => {
      savePrefs();
      loadGraph();
    })
  );
  els.branchFilter.addEventListener('input', renderBranches);

  // Ansichtsoptionen merken
  const VIEW_KEY = 'gbv.view';
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) || '{}');
    if (typeof v.lanes === 'boolean') els.lanes.checked = v.lanes;
    if (typeof v.compact === 'boolean') els.compact.checked = v.compact;
  } catch { /* ignorieren */ }
  const saveView = () => localStorage.setItem(VIEW_KEY, JSON.stringify({ lanes: els.lanes.checked, compact: els.compact.checked }));
  applyDensity();

  els.lanes.addEventListener('change', () => { saveView(); relayout(); });
  els.compact.addEventListener('change', () => {
    const anchor = state.selected >= 0 ? state.selected : Math.floor(els.viewport.scrollTop / ROW_H);
    saveView();
    applyDensity();
    relayout();
    if (state.selected >= 0) selectRow(state.selected, { center: true });
    else els.viewport.scrollTop = anchor * ROW_H;
  });

  let searchTimer;
  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => applySearch(false), 150);
  });
  els.search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') applySearch(true);
    if (e.key === 'Escape') { els.search.value = ''; applySearch(false); }
  });

  els.fetch.addEventListener('click', async () => {
    if (!state.repo) return;
    els.fetch.disabled = true;
    els.fetch.textContent = 'Fetch…';
    try {
      await window.api.fetch(state.repo);
      toast('Fetch abgeschlossen');
      await loadGraph({ silent: true });
      checkPrWatch(true);
    } catch (err) {
      toast(cleanErr(err), true);
    } finally {
      els.fetch.disabled = false;
      els.fetch.textContent = 'Fetch';
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'F5' || (e.ctrlKey && e.key.toLowerCase() === 'r')) { e.preventDefault(); loadGraph(); return; }
    if (e.ctrlKey && e.key.toLowerCase() === 'f') { e.preventDefault(); els.search.focus(); els.search.select(); return; }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (!state.data) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); selectRow(Math.min(state.selected + 1, state.data.commits.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); selectRow(Math.max(state.selected - 1, 0)); }
    if (e.key === 'Escape' && state.highlight) clearHighlight();
    if (e.key.toLowerCase() === 'g') setView(state.view === 'graph' ? 'list' : 'graph');
    if (e.key.toLowerCase() === 'd') setView(state.view === 'diagram' ? 'list' : 'diagram');
  });

  // Beim Zurückkehren ins Fenster still aktualisieren
  window.api.onFocus(() => {
    if (state.repo && Date.now() - state.lastLoad > 4000) loadGraph({ silent: true });
  });

  // Jede Minute im Hintergrund still neu laden (nur lokale Daten, kein Fetch)
  const AUTO_REFRESH_MS = 60 * 1000;
  setInterval(() => {
    if (state.repo && Date.now() - state.lastLoad >= AUTO_REFRESH_MS - 1000) loadGraph({ silent: true });
  }, AUTO_REFRESH_MS);
  // Pull Requests mit „nach dem Mergen löschen“ alle 5 Minuten prüfen
  setInterval(() => checkPrWatch(true), 5 * 60 * 1000);

  document.querySelectorAll('#details-tabs button').forEach((b) => b.addEventListener('click', () => setDetailsTab(b.dataset.tab)));

  /**
   * Gemerkte PRs prüfen und – wenn gemergt – deren Branch löschen lassen.
   * Höchstens alle 2 Minuten je Repository, außer force.
   */
  const prChecked = new Map();
  async function checkPrWatch(force = false) {
    const repo = state.repo;
    if (!repo || (!force && Date.now() - (prChecked.get(repo) || 0) < 2 * 60 * 1000)) return;
    prChecked.set(repo, Date.now());
    let res;
    try { res = await window.api.checkPrWatch(repo); } catch { return; }
    if (!res?.length || state.repo !== repo) return;
    const msgs = res.map((r) => (r.closed
      ? `PR #${r.pr} wurde ohne Merge geschlossen – „${r.branch}“ bleibt bestehen.`
      : `PR #${r.pr} ist gemergt – Branch „${r.branch}“ gelöscht${r.remoteDeleted && r.localDeleted ? ' (GitHub und lokal)' : r.localDeleted ? ' (lokal)' : ' (GitHub)'}.${r.errors.length ? ' ' + r.errors.join(' ') : ''}`));
    toast(msgs.join('\n'), res.some((r) => r.errors?.length));
    loadGraph({ silent: true });
  }

  /** Eigene Farbe für einen Branch setzen (null = zurücksetzen) und alles neu zeichnen. */
  async function setBranchColor(name, color) {
    if (!state.repo) return;
    const key = name == null ? null : colorKey(name);
    const map = await window.api.setBranchColor(state.repo, key, color);
    window.AppSettings.branchColors[state.repo] = map;
    applyColors();
  }

  /** Branch (lokal + Remote-Gegenstück) aus- oder einblenden und Graph neu laden. */
  async function setBranchHidden(name, hidden) {
    if (!state.repo) return;
    const key = name == null ? null : colorKey(name);
    const isHead = state.data?.branches.some((b) => !b.remote && b.name === state.data.head && plainName(b) === key);
    if (hidden && isHead) {
      return toast(`„${key}“ ist ausgecheckt und kann nicht ausgeblendet werden.`, true);
    }
    await window.api.setBranchHidden(state.repo, key, hidden);
    if (hidden && state.highlight && colorKey(state.highlight.name) === key) state.highlight = null;
    toast(key == null ? 'Alle Branches eingeblendet' : hidden ? `„${key}“ ausgeblendet` : `„${key}“ wieder eingeblendet`);
    await loadGraph({ silent: true });
  }

  function applyColors() {
    state.customColors = window.AppSettings.branchColors[state.repo] || {};
    if (!state.data) return;
    computeLaneOverrides();
    if (state.highlight) state.highlight.remap = null;
    renderBranches();
    renderVisible();
    const c = state.data.commits[state.selected];
    if (c && !els.details.classList.contains('hidden')) showDetails(c);
  }

  // Schnittstelle für den KI-Chat (chat.js) und die Branch-Aktionen (branches.js)
  window.App = {
    getRepo: () => state.repo,
    reload: () => loadGraph({ silent: true }),
    getData: () => state.data,
    getDeleted: () => state.deleted,
    getForks: () => state.forks,
    getSelectedCommit: () => state.data?.commits[state.selected] || null,
    // für die Diagramm-Ansicht (diagram.js)
    getLayout: () => state.layout,
    getUi: () => ({ selected: state.selected, highlight: state.highlight, matches: state.matches }),
    colorOf: (idx) => colorOf(idx),
    customColor: (name) => customColor(name),
    forksAt: (hash) => forksAt(hash),
    ownerOf: (hash) => state.owner.get(hash) || null,
    ghostAt: (hash) => {
      const g = state.ghosts.get(hash);
      return g && deletedShown(g.name) ? g : null;
    },
    remotesShown: () => els.remotes.checked,
    selectRow: (i) => selectRow(i),
    focusByName: (name) => {
      const b = state.data?.branches.find((x) => x.name === name) || state.deleted.get(name);
      if (b) toggleHighlight(b);
    },
    branchColor: (name) => branchColor(name),
    colorKey: (name) => colorKey(name),
    plainName,
    setBranchColor,
    setBranchHidden,
    checkPrWatch,
    applyColors,
    toast,
    cleanErr,
    esc,
    short,
  };

  // ---------- Start ----------
  (async () => {
    loadPrefs();
    if (localStorage.getItem('detailsWide')) els.details.classList.add('wide');
    const s = await window.api.getSettings();
    window.AppSettings.language = s.language === 'en' ? 'en' : 'de';
    window.AppSettings.branchColors = s.branchColors || {};
    window.AppSettings.shownDeleted = s.shownDeleted || {};
    state.repos = s.repos || [];
    renderRepos();
    if (s.lastRepo && state.repos.includes(s.lastRepo)) openRepo(s.lastRepo);
  })();
})();
