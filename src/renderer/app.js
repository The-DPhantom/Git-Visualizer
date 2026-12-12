'use strict';

(() => {
  // Zeilenhöhe / Spurbreite hängen von der Ansicht ab (Liste vs. nur Graph)
  const SIZES = { list: { row: 30, lane: 18 }, graph: { row: 28, lane: 28 } };
  let ROW_H = SIZES.list.row;
  let LANE_W = SIZES.list.lane;
  const GRAPH_PAD = 10;
  const MAX_LANES = 40;
  const OVERSCAN = 15;
  const CONT_COLOR = '#e879f9'; // Fortsetzung eines fokussierten Branches
  const { parseMergeSubject, computeLayout, sinkEmptyCommits, inferBranches, ancestors, computeForks, simplifyCommits, plainName, PALETTE } = window.GraphLayout;

  const $ = (id) => document.getElementById(id);
  const els = {
    repoList: $('repo-list'), repoEmpty: $('repo-empty'),
    branchList: $('branch-list'), branchFilter: $('branch-filter'), branchCount: $('branch-count'),
    repoName: $('repo-name'), repoMeta: $('repo-meta'),
    search: $('search'), simplify: $('opt-simplify'), content: $('opt-content'), remotes: $('opt-remotes'), limit: $('opt-limit'),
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
  };

  // ---------- Hilfsfunktionen ----------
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

  const colorOf = (idx) => PALETTE[idx % PALETTE.length];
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
        <button class="icon-btn repo-menu" data-act="folder" title="Im Explorer öffnen">📂</button>
        <button class="icon-btn repo-menu" data-act="remove" title="Aus Liste entfernen">✕</button>`;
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
      state.owner = owner;
      state.ghosts = ghosts;
      if (els.simplify.checked) data.commits = simplifyCommits(data.commits, new Set([...forkPoints.keys(), ...ghosts.keys()]));
      if (els.content.checked) data.commits = sinkEmptyCommits(data.commits);

      state.data = data;
      state.layout = computeLayout(data.commits);
      state.rowByHash = new Map(data.commits.map((c, i) => [c.hash, i]));
      state.selected = prevSelectedHash && state.rowByHash.has(prevSelectedHash) ? state.rowByHash.get(prevSelectedHash) : -1;
      if (state.highlight) {
        const b = data.branches.find((x) => x.name === state.highlight.name);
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
  }

  const sortBranches = (head) => (a, b) => (a.name === head ? -1 : b.name === head ? 1 : b.date - a.date);

  function branchItem(b, d) {
    const row = state.rowByHash.get(b.hash);
    const color = row != null ? colorOf(state.layout.rows[row].color) : '#555b6b';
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
      forkLine = `<div class="bfork" data-jump="${esc(fork.at)}" title="Zum Abzweigpunkt springen">⑂ von <b>${esc(fork.from)}</b> bei ${short(fork.at)} · ${fork.ahead} Commit${fork.ahead === 1 ? '' : 's'} seitdem</div>`;
    } else if (fork?.root) {
      forkLine = '<div class="bfork muted">Hauptbranch</div>';
    } else if (fork?.unknown) {
      forkLine = '<div class="bfork muted" title="Erhöhe das Commit-Limit, um den Abzweigpunkt zu finden">Abzweigung nicht im geladenen Bereich</div>';
    }
    div.innerHTML = `<span class="dot" style="background:${color}"></span><div class="bmain"><div class="btop"><span class="bname">${esc(b.name)}</span>${badges.join('')}<span class="badge">${esc(relTime(b.date))}</span></div>${forkLine}</div>`;
    div.querySelector('[data-jump]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      jumpToCommit(fork.at);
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
    if (row != null) selectRow(row, { center: true });
    else toast('Dieser Commit ist nicht geladen – erhöhe das Limit.');
  }

  /** Farbe der Spur, auf der die Spitze eines Branches liegt. */
  function branchColor(name) {
    const b = state.data?.branches.find((x) => x.name === name);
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
    return {
      name: b.name, set, tipRow, beyond, cont, equiv,
      continuedBy: [...continuedBy.values()].sort((p, q) => q.added - p.added),
      continuedKeys: new Set(continuedBy.keys()),
      time: tipRow != null ? commits[tipRow].time : b.date,
    };
  }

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
      ? ` · weitergeführt in ${h.continuedBy.map((c) => `${c.name} (+${c.added})`).join(', ')}`
      : h.cont.size ? ` · ${h.cont.size} Commit${h.cont.size === 1 ? '' : 's'} bauen darauf auf` : '';
    els.statusLeft.textContent = `Fokus: ${h.name} · letzter Commit ${dtf.format(h.time)} (${relTime(h.time)})${contText} · ${other} Commit${other === 1 ? '' : 's'} darüber nicht enthalten${equivText} · Esc zum Aufheben`;
  }

  function equivLabel(h) {
    const n = h.equiv.size;
    const merges = [...h.equiv].every((x) => state.data.commits[state.rowByHash.get(x)]?.parents.length > 1);
    return merges ? `${n} leere${n === 1 ? 'r' : ''} Merge${n === 1 ? '' : 's'}` : `${n} leere${n === 1 ? 'r' : ''} Commit${n === 1 ? '' : 's'}`;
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
      contLabel = `<span class="fl-cont" data-jump="${esc(first.hash)}" title="Weitergeführt in: ${esc(h.continuedBy.map((c) => `${c.name} (+${c.added} Commits)`).join(', '))} – Klick springt zur Spitze">↗ weiter in <b>${esc(first.name)}</b> +${first.added}${rest.length ? ` · +${rest.length} weitere` : ''}</span>`;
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
        <button class="focus-close" title="Fokus aufheben (Esc)">✕</button></span>`;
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
    els.spacer.style.height = `${n * ROW_H + 8}px`;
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
      // Fortsetzung des fokussierten Branches: farbiger Ring
      if (cont?.has(c.hash)) svg += `<circle cx="${x}" cy="${y}" r="8.5" fill="${CONT_COLOR}" fill-opacity="0.18" stroke="${CONT_COLOR}" stroke-width="1.8"/>`;
      const isHead = c.refs.some((x) => x.type === 'head');
      if (isHead) svg += `<circle cx="${x}" cy="${y}" r="8.5" fill="none" stroke="#ffffff" stroke-width="1.5"${op}/>`;
      if (r.merge) svg += `<circle cx="${x}" cy="${y}" r="4.5" fill="#0f1117" stroke="${col}" stroke-width="2.2"${op}/>`;
      else svg += `<circle cx="${x}" cy="${y}" r="${isHead ? 5.5 : 5}" fill="${col}" stroke="#0f1117" stroke-width="2"${op}/>`;
      const forked = forksAt(c.hash);
      if (forked.length) {
        // Abzweigpunkt: gestrichelter Ring in der Farbe des abzweigenden Branches
        svg += `<circle cx="${x}" cy="${y}" r="9" fill="none" stroke="${branchColor(forked[0])}" stroke-width="1.6" stroke-dasharray="3 2"${op}/>`;
      }
      if (i === state.selected) svg += `<circle cx="${x}" cy="${y}" r="11.5" fill="none" stroke="${col}" stroke-width="1" opacity="0.8"/>`;
    }
    els.svg.innerHTML = svg;

    // --- Zeilen ---
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.appendChild(rowEl(i, gw));
    for (let i = start; i < end; i++) {
      if (state.highlight?.tipRow === i) continue; // dort sitzt schon die Fokus-Linie
      const fm = forkMarkerEl(i, gw);
      if (fm) frag.appendChild(fm);
    }
    const marker = focusMarkerEl();
    if (marker) frag.appendChild(marker);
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

    const refs = c.refs
      .filter((x) => x.type !== 'remote' || els.remotes.checked)
      .map((x) => {
        if (x.type === 'head') return x.detached ? '<span class="ref head" title="HEAD (detached)">HEAD</span>' : '';
        if (x.type === 'local') return `<span class="ref local${x.current ? ' current' : ''}" data-focus="${esc(x.name)}" style="background:${color}" title="${x.current ? 'Aktueller Branch: ' : 'Branch: '}${esc(x.name)} – Klick: Branch fokussieren">${x.current ? '⎇ ' : ''}${esc(x.name)}</span>`;
        if (x.type === 'remote') return `<span class="ref remote" data-focus="${esc(x.name)}" style="color:${color};border-color:${color}" title="Remote-Branch ${esc(x.name)} – Klick: Branch fokussieren">☁ ${esc(x.name)}</span>`;
        if (x.type === 'tag') return `<span class="ref tag" title="Tag">🏷 ${esc(x.name)}</span>`;
        return '';
      })
      .join('');

    const forkBadges = forksAt(c.hash)
      .map((n) => {
        const f = state.forks.get(n);
        const bc = branchColor(n);
        return `<span class="ref fork" style="color:${bc};border-color:${bc}" title="Hier ist „${esc(n)}“ von „${esc(f?.from)}“ abgezweigt (${f?.ahead} Commit(s) seitdem)">⑂ ${esc(n)}</span>`;
      })
      .join('');
    const g = state.ghosts.get(c.hash);
    const ghost = g
      ? `<span class="ref ghost" style="color:${color};border-color:${color}" title="Branch „${esc(g.name)}“ gibt es nicht mehr – ${g.pr ? `über PR #${esc(g.pr)}` : 'per Merge'} (${short(g.merge)}) eingeflossen. Der Name stammt aus der Merge-Nachricht.">⌀ ${esc(g.name)}</span>`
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

  // ---------- Auswahl & Details ----------
  function selectRow(i, { center = false } = {}) {
    const d = state.data;
    if (!d || i < 0 || i >= d.commits.length) return;
    state.selected = i;
    const vp = els.viewport;
    const y = i * ROW_H;
    if (center) vp.scrollTop = Math.max(0, y - vp.clientHeight / 2 + ROW_H / 2);
    else if (y < vp.scrollTop) vp.scrollTop = y;
    else if (y + ROW_H > vp.scrollTop + vp.clientHeight) vp.scrollTop = y + ROW_H - vp.clientHeight;
    renderVisible();
    showDetails(d.commits[i]);
  }

  let detailsToken = 0;
  async function showDetails(c) {
    const token = ++detailsToken;
    els.details.classList.remove('hidden');
    const parents = c.parents
      .map((p, i) => `<a class="link mono" data-hash="${esc(p)}">${short(p)}</a>${c.parents.length > 1 ? ` <span class="muted">(${i === 0 ? 'Ziel' : 'Quelle'})</span>` : ''}`)
      .join(', ') || '<span class="muted">– (Root-Commit)</span>';
    const refs = c.refs.filter((r) => r.name).map((r) => `<span class="d-chip" data-branch="${esc(r.name)}">${r.type === 'tag' ? '🏷 ' : r.type === 'remote' ? '☁ ' : '⎇ '}${esc(r.name)}</span>`).join('');
    // Abzweig-Infos: Branches, die hier abzweigen, und woher die Branches auf diesem Commit kommen
    const forkLines = [];
    for (const n of forksAt(c.hash)) {
      const f = state.forks.get(n);
      forkLines.push(`<div class="d-fork"><span class="d-fork-icon" style="color:${branchColor(n)}">⑂</span><span><b>${esc(n)}</b> zweigt hier von <b>${esc(f.from)}</b> ab · ${f.ahead} Commit${f.ahead === 1 ? '' : 's'} seitdem</span></div>`);
    }
    for (const r of c.refs) {
      if (r.type !== 'local' && r.type !== 'remote') continue;
      const f = state.forks.get(r.name);
      if (f?.from) {
        forkLines.push(`<div class="d-fork"><span class="d-fork-icon" style="color:${branchColor(r.name)}">↰</span><span><b>${esc(r.name)}</b> wurde von <b>${esc(f.from)}</b> bei <a class="link mono" data-hash="${esc(f.at)}">${short(f.at)}</a> abgezweigt · ${f.ahead} Commit${f.ahead === 1 ? '' : 's'} seitdem</span></div>`);
      } else if (f?.root) {
        forkLines.push(`<div class="d-fork"><span class="d-fork-icon">★</span><span><b>${esc(r.name)}</b> ist ein Hauptbranch</span></div>`);
      }
    }
    const own = state.owner.get(c.hash);
    let ownerHtml = '';
    if (own) {
      const dot = `<span class="owner-dot" style="background:${colorOf(state.layout.rows[state.rowByHash.get(c.hash)]?.color ?? 0)}"></span>`;
      ownerHtml = own.deleted
        ? `<dt>Branch</dt><dd>${dot}<b>${esc(own.name)}</b> <span class="badge gone" title="Der Name stammt aus der Merge-Nachricht">gelöscht</span>${own.merge ? ` <span class="muted">· ${own.pr ? `über PR #${esc(own.pr)}` : 'gemergt'} in</span> <a class="link mono" data-hash="${esc(own.merge)}">${short(own.merge)}</a>` : ''}</dd>`
        : `<dt>Branch</dt><dd>${dot}<b>${esc(own.name)}</b></dd>`;
    }
    const mergeHtml = c.parents.length > 1 ? mergeFlowHtml(c) : '';
    const forkHtml = forkLines.length ? `<div class="d-section-title">Abzweigungen</div>${forkLines.join('')}` : '';

    els.detailsBody.innerHTML = `
      <p class="d-subject">${esc(c.subject)}</p>
      <div id="d-body-slot"></div>
      ${mergeHtml}
      <dl class="d-grid">
        <dt>Commit</dt><dd class="mono"><a class="link" id="d-copy" title="Hash kopieren">${esc(c.hash)}</a></dd>
        <dt>Autor</dt><dd>${esc(c.author)} <span class="muted">&lt;${esc(c.email)}&gt;</span></dd>
        <dt>Datum</dt><dd>${esc(dtf.format(c.time))} <span class="muted">(${esc(relTime(c.time))})</span></dd>
        <dt>Eltern</dt><dd>${parents}${c.emptyOf ? ` <span class="empty-badge" title="Dateistand identisch mit ${short(c.emptyOf)}">≡ ${c.parents.length > 1 ? 'leerer Merge' : 'leer'}</span>` : ''}</dd>
        ${ownerHtml}
      </dl>
      ${c.emptyOf ? `<div class="d-note">≡ ${c.parents.length > 1 ? 'Dieser Merge' : 'Dieser Commit'} ändert keine Dateien: der Stand ist identisch mit <a class="link mono" data-hash="${esc(c.emptyOf)}">${short(c.emptyOf)}</a>. Branches, die ${short(c.emptyOf)} enthalten, sind inhaltlich auf demselben Stand.</div>` : ''}
      ${refs ? `<div class="d-section-title">Zeigt hierauf</div><div class="d-chips">${refs}</div>` : ''}
      ${forkHtml}
      <div class="d-section-title">Enthalten in Branches</div>
      <div id="d-contains" class="d-chips"><span class="muted">Lade…</span></div>
      <div class="d-section-title">Geänderte Dateien</div>
      <div id="d-stat" class="d-stat muted">Lade…</div>
      <div class="d-section-title">Vergleich mit Branch</div>
      <div id="d-compare" class="cmp"></div>`;

    mountCompare(c);

    els.detailsBody.querySelectorAll('[data-hash]').forEach((a) =>
      a.addEventListener('click', () => {
        const row = state.rowByHash.get(a.dataset.hash);
        if (row != null) selectRow(row, { center: true });
        else toast('Dieser Commit ist nicht geladen – erhöhe das Limit.');
      })
    );
    $('d-copy').addEventListener('click', () => {
      navigator.clipboard.writeText(c.hash);
      toast('Commit-Hash kopiert');
    });

    try {
      const info = await window.api.commit(state.repo, c.hash);
      if (token !== detailsToken) return;
      const body = info.body.split('\n').slice(1).join('\n').trim();
      if (body) $('d-body-slot').innerHTML = `<p class="d-body">${esc(body)}</p>`;
      const cont = $('d-contains');
      cont.innerHTML = info.containedIn.length
        ? info.containedIn.slice(0, 60).map((b) => `<span class="d-chip" data-branch="${esc(b)}">${esc(b)}</span>`).join('') + (info.containedIn.length > 60 ? `<span class="muted">+${info.containedIn.length - 60} weitere</span>` : '')
        : '<span class="muted">In keinem Branch (z.B. nur über Tag erreichbar)</span>';
      const stat = $('d-stat');
      stat.textContent = info.stat || 'Keine Dateiänderungen';
      stat.classList.toggle('muted', !info.stat);
      els.detailsBody.querySelectorAll('[data-branch]').forEach((chip) =>
        chip.addEventListener('click', () => {
          const b = state.data.branches.find((x) => x.name === chip.dataset.branch);
          if (b) toggleHighlight(b);
        })
      );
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
    ROW_H = SIZES[view].row;
    LANE_W = SIZES[view].lane;
    document.body.classList.toggle('graph-mode', view === 'graph');
    document.documentElement.style.setProperty('--row-h', `${ROW_H}px`);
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
      setView(p.view === 'graph' ? 'graph' : 'list', { keepPosition: false });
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

  // Schnittstelle für den KI-Chat (chat.js)
  window.App = {
    getRepo: () => state.repo,
    reload: () => loadGraph({ silent: true }),
  };

  // ---------- Start ----------
  (async () => {
    loadPrefs();
    if (localStorage.getItem('detailsWide')) els.details.classList.add('wide');
    const s = await window.api.getSettings();
    state.repos = s.repos || [];
    renderRepos();
    if (s.lastRepo && state.repos.includes(s.lastRepo)) openRepo(s.lastRepo);
  })();
})();
