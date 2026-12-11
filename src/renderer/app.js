'use strict';

(() => {
  let ROW_H = 30;
  let LANE_W = 18;
  let GRAPH_PAD = 10;
  let NODE_R = 5;
  const MAX_LANES = 40;
  const OVERSCAN = 15;
  const MAX_REFS_COMPACT = 2;
  const { computeLayout, computeBranchLayout, firstParentChain, PALETTE } = window.GraphLayout;

  const $ = (id) => document.getElementById(id);
  const els = {
    repoList: $('repo-list'), repoEmpty: $('repo-empty'),
    branchList: $('branch-list'), branchFilter: $('branch-filter'), branchCount: $('branch-count'),
    repoName: $('repo-name'), repoMeta: $('repo-meta'),
    search: $('search'), simplify: $('opt-simplify'), remotes: $('opt-remotes'), limit: $('opt-limit'),
    lanes: $('opt-lanes'), compact: $('opt-compact'),
    fetch: $('btn-fetch'), refresh: $('btn-refresh'),
    viewport: $('viewport'), spacer: $('spacer'), svg: $('graph-svg'), rows: $('rows'),
    placeholder: $('placeholder'), placeholderText: $('placeholder-text'),
    details: $('details'), detailsBody: $('details-body'),
    statusLeft: $('status-left'), statusRight: $('status-right'), toast: $('toast'),
    hGraph: document.querySelector('.h-graph'),
  };

  const state = {
    repos: [],
    repo: null,
    data: null,
    layout: null,
    rowByHash: new Map(),
    selected: -1,
    highlight: null, // { name, chain:Set }
    matches: null, // Set von Zeilen
    lastLoad: 0,
    loading: false,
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
  }

  async function openRepo(repo) {
    if (state.repo !== repo) {
      state.selected = -1;
      state.highlight = null;
      els.details.classList.add('hidden');
      els.viewport.scrollTop = 0;
    }
    state.repo = repo;
    renderRepos();
    window.api.setLastRepo(repo);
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
        simplify: els.simplify.checked,
        remotes: els.remotes.checked,
      });
      if (state.repo !== repo) return; // inzwischen anderes Repo gewählt
      state.data = data;
      state.rowByHash = new Map(data.commits.map((c, i) => [c.hash, i]));
      state.layout = buildLayout(data);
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
      els.statusLeft.textContent = `${data.commits.length.toLocaleString('de-DE')} Commits${data.truncated ? ` (auf ${data.limit.toLocaleString('de-DE')} begrenzt)` : ''} · ${data.branches.filter((b) => !b.remote).length} lokale / ${data.branches.filter((b) => b.remote).length} Remote-Branches`;
      els.statusRight.textContent = `${repo} · ${ms} ms`;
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
    if (state.highlight) {
      const b = state.data.branches.find((x) => x.name === state.highlight.name);
      state.highlight = b ? makeHighlight(b) : null;
    }
    renderBranches();
    layoutViewport();
    renderVisible();
  }

  function applyDensity() {
    const compact = els.compact.checked;
    ROW_H = compact ? 22 : 30;
    LANE_W = compact ? 13 : 18;
    GRAPH_PAD = compact ? 6 : 10;
    NODE_R = compact ? 3.8 : 5;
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
    div.title = `${b.name}\nLetzter Commit: ${dtf.format(b.date)}${b.upstream ? `\nUpstream: ${b.upstream}` : ''}\n\nKlick: zum Commit springen · Doppelklick: Branch hervorheben`;
    div.innerHTML = `<span class="dot" style="background:${color}"></span><span class="bname">${esc(b.name)}</span>${badges.join('')}<span class="badge">${esc(relTime(b.date))}</span>`;
    div.addEventListener('click', () => {
      if (row == null) {
        toast('Der Branch-Tip liegt außerhalb der geladenen Commits – erhöhe das Limit.');
        return;
      }
      selectRow(row, { center: true });
    });
    div.addEventListener('dblclick', () => toggleHighlight(b));
    return div;
  }

  function makeHighlight(b) {
    const chain = firstParentChain(state.data.commits, b.hash);
    const lanes = new Set();
    for (const h of chain) lanes.add(state.layout.rows[state.rowByHash.get(h)].color);
    return { name: b.name, chain, lanes };
  }

  function toggleHighlight(b) {
    if (state.highlight?.name === b.name) state.highlight = null;
    else state.highlight = makeHighlight(b);
    renderBranches();
    renderVisible();
    if (state.highlight) toast(`Branch „${b.name}“ hervorgehoben – Doppelklick erneut zum Aufheben`);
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
    const hl = state.highlight?.chain;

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
        if (s.tail) { tails.push({ d: `M${x2} ${y1}V${y1 + ROW_H * 0.7}`, c: s.color }); continue; }
        const dim = hl && !state.highlight.lanes.has(s.color);
        const map = dim ? dimByColor : byColor;
        const key = s.color;
        map.set(key, (map.get(key) || '') + segPath(x1, y1, x2, y1 + ROW_H));
      }
      for (const st of r.stubs) {
        tails.push({ d: `M${xOf(r.col)} ${y1}V${y1 + ROW_H * 0.75}`, c: st.color });
      }
    }

    let svg = '';
    for (const [c, dPath] of dimByColor) svg += `<path d="${dPath}" stroke="${colorOf(c)}" stroke-width="2" fill="none" opacity="0.2"/>`;
    for (const [c, dPath] of byColor) svg += `<path d="${dPath}" stroke="${colorOf(c)}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    for (const t of tails) svg += `<path d="${t.d}" stroke="${colorOf(t.c)}" stroke-width="2" fill="none" stroke-dasharray="2 3" opacity="0.6"/>`;

    // --- Knoten ---
    for (let i = start; i < end; i++) {
      const r = L.rows[i];
      const c = d.commits[i];
      const x = xOf(r.col);
      if (x > maxX) continue;
      const y = yOf(i);
      const col = colorOf(r.color);
      const op = hl && !hl.has(c.hash) ? ' opacity="0.3"' : '';
      const isHead = c.refs.some((x) => x.type === 'head');
      const k = NODE_R / 5;
      if (isHead) svg += `<circle cx="${x}" cy="${y}" r="${8.5 * k}" fill="none" stroke="#ffffff" stroke-width="1.5"${op}/>`;
      if (r.merge) svg += `<circle cx="${x}" cy="${y}" r="${4.5 * k}" fill="#0f1117" stroke="${col}" stroke-width="2.2"${op}/>`;
      else svg += `<circle cx="${x}" cy="${y}" r="${(isHead ? 5.5 : 5) * k}" fill="${col}" stroke="#0f1117" stroke-width="2"${op}/>`;
      if (i === state.selected) svg += `<circle cx="${x}" cy="${y}" r="${10 * k}" fill="none" stroke="${col}" stroke-width="1" opacity="0.8"/>`;
    }
    els.svg.innerHTML = svg;

    // --- Zeilen ---
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i++) frag.appendChild(rowEl(i, gw));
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
    if (state.highlight && !state.highlight.chain.has(c.hash)) cls += ' dim';
    if (state.matches?.has(i)) cls += ' match';
    div.className = cls;
    div.style.top = `${i * ROW_H}px`;
    div.dataset.row = i;

    const refs = refChips(c.refs, color, r.lane);

    div.innerHTML = `
      <div class="c-graph" style="width:${gw}px"></div>
      <div class="c-msg">${refs}<span class="subject" title="${esc(c.subject)}">${esc(c.subject)}</span></div>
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
      if (x.type === 'local') {
        const rem = synced.get(x.name);
        const title = `${x.current ? 'Aktueller Branch: ' : 'Branch: '}${x.name}${rem ? `\nGleicher Stand auf: ${rem.join(', ')}` : ''}`;
        return `<span class="ref local${x.current ? ' current' : ''}" style="background:${color}" title="${esc(title)}">${x.current ? '⎇ ' : ''}${esc(x.name)}${rem ? ' <span class="ref-cloud">☁</span>' : ''}</span>`;
      }
      if (x.type === 'remote') return `<span class="ref remote" style="color:${color};border-color:${color}" title="Remote-Branch: ${esc(x.name)}">☁ ${esc(x.name)}</span>`;
      if (x.type === 'tag') return `<span class="ref tag" title="Tag: ${esc(x.name)}">🏷 ${esc(x.name)}</span>`;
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
      .map((p) => `<a class="link mono" data-hash="${esc(p)}">${short(p)}</a>`)
      .join(', ') || '<span class="muted">– (Root-Commit)</span>';
    const refs = c.refs.filter((r) => r.name).map((r) => `<span class="d-chip" data-branch="${esc(r.name)}">${r.type === 'tag' ? '🏷 ' : r.type === 'remote' ? '☁ ' : '⎇ '}${esc(r.name)}</span>`).join('');
    els.detailsBody.innerHTML = `
      <p class="d-subject">${esc(c.subject)}</p>
      <div id="d-body-slot"></div>
      <dl class="d-grid">
        <dt>Commit</dt><dd class="mono"><a class="link" id="d-copy" title="Hash kopieren">${esc(c.hash)}</a></dd>
        <dt>Autor</dt><dd>${esc(c.author)} <span class="muted">&lt;${esc(c.email)}&gt;</span></dd>
        <dt>Datum</dt><dd>${esc(dtf.format(c.time))} <span class="muted">(${esc(relTime(c.time))})</span></dd>
        <dt>Eltern</dt><dd>${parents}${c.parents.length > 1 ? ' <span class="badge">Merge</span>' : ''}</dd>
      </dl>
      ${refs ? `<div class="d-section-title">Zeigt hierauf</div><div class="d-chips">${refs}</div>` : ''}
      <div class="d-section-title">Enthalten in Branches</div>
      <div id="d-contains" class="d-chips"><span class="muted">Lade…</span></div>
      <div class="d-section-title">Geänderte Dateien</div>
      <div id="d-stat" class="d-stat muted">Lade…</div>`;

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

  els.refresh.addEventListener('click', () => loadGraph());
  [els.simplify, els.remotes, els.limit].forEach((el) => el.addEventListener('change', () => loadGraph()));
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
    if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return;
    if (!state.data) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); selectRow(Math.min(state.selected + 1, state.data.commits.length - 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); selectRow(Math.max(state.selected - 1, 0)); }
    if (e.key === 'Escape' && state.highlight) { state.highlight = null; renderBranches(); renderVisible(); }
  });

  // Beim Zurückkehren ins Fenster still aktualisieren
  window.api.onFocus(() => {
    if (state.repo && Date.now() - state.lastLoad > 4000) loadGraph({ silent: true });
  });

  // ---------- Start ----------
  (async () => {
    const s = await window.api.getSettings();
    state.repos = s.repos || [];
    renderRepos();
    if (s.lastRepo && state.repos.includes(s.lastRepo)) openRepo(s.lastRepo);
  })();
})();
