'use strict';

/*
 * Branch-Vergleich im Detailpanel:
 * Stand A (gewählter Commit) gegen Branch B – eigene Commits je Seite als
 * Mini-Graph, leere Merges, geänderte Dateien und durchsuchbarer Diff.
 */
(function () {
  const { computeLayout, PALETTE } = window.GraphLayout;
  const ROW = 24;
  const LANE = 14;
  const PAD = 8;
  const MAX_ROWS = 400;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const short = (h) => (h || '').slice(0, 8);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Text escapen und Suchtreffer markieren. */
  function mark(text, q) {
    if (!q) return esc(text);
    const re = new RegExp(escRe(q), 'gi');
    let out = '', last = 0, m;
    while ((m = re.exec(text))) {
      out += esc(text.slice(last, m.index)) + `<mark>${esc(m[0])}</mark>`;
      last = m.index + m[0].length;
      if (!m[0].length) re.lastIndex++;
    }
    return out + esc(text.slice(last));
  }

  /** Diff in Abschnitte je Datei zerlegen. */
  function splitPatch(patch) {
    const chunks = [];
    const re = /^diff --git /gm;
    const starts = [];
    let m;
    while ((m = re.exec(patch))) starts.push(m.index);
    starts.forEach((s, i) => chunks.push(patch.slice(s, starts[i + 1] ?? patch.length)));
    return chunks;
  }

  /** Diff-Text einfärben (Suchtreffer optional markiert). */
  function diffHtml(patch, q = '') {
    const lines = patch ? patch.replace(/^\n+|\n+$/g, '').split('\n').slice(0, 4000).map((l) => {
      const cls = l.startsWith('+') && !l.startsWith('+++') ? 'add' : l.startsWith('-') && !l.startsWith('---') ? 'del' : l.startsWith('@@') ? 'hunk' : /^(diff|index|---|\+\+\+|similarity|rename|new file|deleted file)/.test(l) ? 'meta' : '';
      return `<span class="dl ${cls}">${mark(l, q) || ' '}</span>`;
    }).join('') : '';
    return `<pre class="cmp-diff">${lines || '<span class="dl muted">Kein Text-Diff</span>'}</pre>`;
  }

  /** Pfad, bei dem nur der Ordner gekürzt wird – der Dateiname bleibt lesbar. */
  function pathHtml(p, q) {
    const k = p.lastIndexOf('/') + 1;
    return `${k ? `<span class="p-dir">${mark(p.slice(0, k), q)}</span>` : ''}<span class="p-name">${mark(p.slice(k), q)}</span>`;
  }

  const STATUS = { A: 'Neu', D: 'Gelöscht', M: 'Geändert', R: 'Umbenannt', C: 'Kopiert', T: 'Typ geändert' };

  /** Eine Datei als aufklappbare Zeile – für Vergleich und Commit-Details gleich. */
  function fileHtml(f, { i, open = false, diff = '', q = '', extra = '' }) {
    const nums = f.add == null ? '<span class="muted">binär</span>' : `<span class="add">+${f.add}</span> <span class="del">−${f.del}</span>`;
    return `<div class="cmp-file${open ? ' open' : ''}">
      <div class="cmp-fhead" data-file="${i}" title="${STATUS[f.status] || ''}: ${f.from ? `${esc(f.from)} → ` : ''}${esc(f.path)}"><span class="cmp-st st-${esc(f.status)}">${esc(f.status)}</span><span class="cmp-path">${pathHtml(f.path, q)}</span>${extra}<span class="cmp-nums">${nums}</span></div>
      ${f.from ? `<div class="cmp-from">vorher ${mark(f.from, q)}</div>` : ''}${open ? diff || '' : ''}</div>`;
  }

  /**
   * Bindet den Vergleich in einen Container ein.
   * opts: { repo, base, baseLabel, branches, suggest, colorOf(name), jump(hash), relTime, getTarget, setTarget }
   */
  function mount(root, opts) {
    const st = { data: null, target: null, q: '', tab: 'graph', open: new Set(), closed: new Set(), token: 0 };

    root.innerHTML = `
      <div class="cmp-pick">
        <input class="input cmp-branch" placeholder="Branch zum Vergleichen suchen…" spellcheck="false" />
        <div class="cmp-suggest hidden"></div>
      </div>
      <div class="cmp-quick d-chips"></div>
      <div class="cmp-result"></div>`;
    const input = root.querySelector('.cmp-branch');
    const list = root.querySelector('.cmp-suggest');
    const quick = root.querySelector('.cmp-quick');
    const result = root.querySelector('.cmp-result');

    // --- Branch-Auswahl ---
    const names = opts.branches.map((b) => b.name);
    quick.innerHTML = opts.suggest
      .filter((n, i, arr) => n && arr.indexOf(n) === i)
      .map((n) => `<span class="d-chip" data-pick="${esc(n)}">${window.Icons.icon('swap')}${esc(n)}</span>`).join('');

    let active = -1;
    function renderList() {
      const q = input.value.trim().toLowerCase();
      const hits = names.filter((n) => !q || n.toLowerCase().includes(q)).slice(0, 50);
      active = Math.min(active, hits.length - 1);
      list.innerHTML = hits.length
        ? hits.map((n, i) => `<div class="cmp-opt${i === active ? ' active' : ''}" data-pick="${esc(n)}"><span class="dot" style="background:${opts.colorOf(n)}"></span>${mark(n, q)}</div>`).join('')
        : '<div class="cmp-opt muted">Kein Branch gefunden</div>';
      list.classList.remove('hidden');
      return hits;
    }
    input.addEventListener('focus', renderList);
    input.addEventListener('input', () => { active = 0; renderList(); });
    input.addEventListener('keydown', (e) => {
      const hits = renderList();
      if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, hits.length - 1); renderList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); renderList(); }
      else if (e.key === 'Enter' && hits[Math.max(active, 0)]) { e.preventDefault(); run(hits[Math.max(active, 0)]); }
      else if (e.key === 'Escape') { list.classList.add('hidden'); input.blur(); }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => setTimeout(() => list.classList.add('hidden'), 150));
    root.addEventListener('mousedown', (e) => {
      const p = e.target.closest('[data-pick]');
      if (p) { e.preventDefault(); run(p.dataset.pick); }
    });

    // --- Vergleich laden ---
    async function run(target) {
      list.classList.add('hidden');
      input.value = target;
      st.target = target;
      opts.setTarget?.(target);
      st.open.clear();
      st.closed.clear();
      const token = ++st.token;
      result.innerHTML = '<p class="muted">Vergleiche…</p>';
      try {
        const data = await window.api.compare(opts.repo, opts.base, target);
        if (token !== st.token) return;
        data.chunks = splitPatch(data.patch);
        st.data = data;
        render();
      } catch (err) {
        if (token === st.token) result.innerHTML = `<p class="cmp-err">${esc(String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))}</p>`;
      }
    }

    function patchFor(f, i) {
      const chunks = st.data.chunks;
      const byName = chunks.find((c) => c.slice(0, c.indexOf('\n')).endsWith(` b/${f.path}`));
      return byName || chunks[i] || '';
    }

    // --- Darstellung ---
    function render() {
      const d = st.data;
      const A = opts.baseLabel, B = st.target;
      const ca = opts.colorOf(A), cb = opts.colorOf(B);
      const side = (s) => d.commits.filter((c) => c.side === s);
      const aAll = side('a'), bAll = side('b');
      const aEmpty = aAll.filter((c) => c.emptyLike).length, bEmpty = bAll.filter((c) => c.emptyLike).length;
      const aReal = aAll.length - aEmpty, bReal = bAll.length - bEmpty;
      const emptyNote = (list) => {
        const n = list.filter((c) => c.emptyLike).length;
        if (!n) return '';
        const merges = list.filter((c) => c.emptyLike).every((c) => c.parents.length > 1);
        return ` <span class="muted">(+${merges ? plural(n, 'leerer Merge', 'leere Merges') : plural(n, 'leerer Commit', 'leere Commits')})</span>`;
      };

      let verdict;
      if (d.a === d.b) verdict = 'Beide zeigen auf denselben Commit.';
      else if (!aReal && !bReal) verdict = d.files.length ? 'Kein eigener Commit auf einer Seite, aber unterschiedliche Dateistände.' : '<b>Inhaltlich identisch</b> – nur leere Merge-Commits unterscheiden sich.';
      else if (!aReal) verdict = `<b style="color:${cb}">${esc(B)}</b> enthält alles aus <b style="color:${ca}">${esc(A)}</b>${aEmpty ? ' (inhaltlich – nur leere Merges fehlen)' : ''} und ist ${plural(bReal, 'Commit', 'Commits')} weiter.`;
      else if (!bReal) verdict = `<b style="color:${ca}">${esc(A)}</b> enthält alles aus <b style="color:${cb}">${esc(B)}</b>${bEmpty ? ' (inhaltlich – nur leere Merges fehlen)' : ''} und ist ${plural(aReal, 'Commit', 'Commits')} weiter.`;
      else verdict = `Auseinanderentwickelt: beide haben eigene Commits.`;

      const base = d.mergeBases[0];
      const baseLink = base ? `<a class="link mono" data-jump="${esc(base)}">${short(base)}</a>` : '<span class="muted">keine gemeinsame Basis</span>';

      result.innerHTML = `
        <div class="cmp-head">
          <span class="cmp-name" style="--c:${ca}" title="Stand A: ${esc(A)}">${esc(A)}</span>
          <button class="icon-btn cmp-swap" title="Seiten tauschen">${window.Icons.icon('swap')}</button>
          <span class="cmp-name" style="--c:${cb}" title="Stand B: ${esc(B)}">${esc(B)}</span>
        </div>
        <div class="cmp-verdict">${verdict}</div>
        <div class="cmp-stats">
          <div><span class="cmp-tag" style="--c:${ca}">A</span> nur hier: <b>${aReal}</b>${emptyNote(aAll)}</div>
          <div><span class="cmp-tag" style="--c:${cb}">B</span> nur hier: <b>${bReal}</b>${emptyNote(bAll)}</div>
          <div class="muted">Gemeinsame Basis: ${baseLink}${d.mergeBases.length > 1 ? ` (+${d.mergeBases.length - 1})` : ''}</div>
        </div>
        <input class="input cmp-search" placeholder="Commits, Dateien und Diff-Inhalt durchsuchen…" spellcheck="false" value="${esc(st.q)}" />
        <div class="segmented cmp-tabs">
          <button data-tab="graph">Verlauf (${aAll.length + bAll.length})</button>
          <button data-tab="files">Dateien (${d.files.length})</button>
        </div>
        <div class="cmp-hits muted"></div>
        <div class="cmp-body"></div>`;

      result.querySelector('.cmp-swap').addEventListener('click', swap);
      const search = result.querySelector('.cmp-search');
      let t;
      search.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { st.q = search.value.trim(); renderBody(); }, 120); });
      search.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') { search.value = ''; st.q = ''; renderBody(); }
      });
      result.querySelectorAll('.cmp-tabs button').forEach((btn) => btn.addEventListener('click', () => { st.tab = btn.dataset.tab; renderBody(); }));
      result.onclick = (e) => { // ersetzt den Listener des vorigen Vergleichs
        const j = e.target.closest('[data-jump]');
        if (j) { opts.jump(j.dataset.jump); return; }
        const f = e.target.closest('[data-file]');
        if (f) {
          const i = Number(f.dataset.file);
          if (f.closest('.cmp-file').classList.contains('open')) { st.open.delete(i); st.closed.add(i); }
          else { st.open.add(i); st.closed.delete(i); }
          renderBody();
        }
      };
      renderBody();
    }

    /** Seiten tauschen: B wird zum gewählten Commit, A zum Vergleichsziel. */
    function swap() {
      if (st.data) opts.onSwap?.(st.target, st.data.b);
    }

    function renderBody() {
      const d = st.data;
      result.querySelectorAll('.cmp-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === st.tab));
      const body = result.querySelector('.cmp-body');
      const hits = result.querySelector('.cmp-hits');
      const q = st.q.toLowerCase();

      // Treffer zählen (für beide Reiter sichtbar)
      const commitHit = (c) => !q || c.subject.toLowerCase().includes(q) || c.author.toLowerCase().includes(q) || c.hash.startsWith(q) || c.refs.some((r) => r.name?.toLowerCase().includes(q));
      const fileHits = d.files.map((f, i) => {
        if (!q) return { f, i, inPath: false, inDiff: 0 };
        const p = patchFor(f, i).toLowerCase();
        let n = 0, k = -1;
        while ((k = p.indexOf(q, k + 1)) !== -1 && n < 999) n++;
        const inPath = f.path.toLowerCase().includes(q) || !!f.from?.toLowerCase().includes(q);
        return { f, i, inPath, inDiff: n };
      });
      const cHits = d.commits.filter((c) => c.side !== 'base' && commitHit(c)).length;
      const fHits = fileHits.filter((h) => h.inPath || h.inDiff).length;
      hits.textContent = q ? `Treffer: ${plural(cHits, 'Commit', 'Commits')} · ${plural(fHits, 'Datei', 'Dateien')}` : '';

      if (st.tab === 'graph') body.innerHTML = graphHtml(commitHit);
      else body.innerHTML = filesHtml(fileHits);
    }

    function graphHtml(commitHit) {
      const d = st.data;
      if (d.commits.length === 0) return '<p class="muted">Keine Commits zu vergleichen.</p>';
      const shown = d.commits.slice(0, MAX_ROWS);
      const inSet = new Set(shown.map((c) => c.hash));
      const lay = computeLayout(shown.map((c) => ({ hash: c.hash, parents: c.side === 'base' ? [] : c.parents.filter((p) => inSet.has(p)) })));
      const lanes = Math.min(lay.maxCol + 1, 12);
      const gw = lanes * LANE + PAD * 2;
      const x = (col) => PAD + col * LANE + LANE / 2;
      const y = (i) => i * ROW + ROW / 2;
      const colA = opts.colorOf(opts.baseLabel), colB = opts.colorOf(st.target);
      const sideColor = (c) => (c.side === 'a' ? colA : c.side === 'b' ? colB : '#8b93a7');

      let svg = '';
      lay.rows.forEach((r, i) => {
        for (const s of r.segments) {
          if (s.tail) continue;
          const x1 = x(s.x1), x2 = x(s.x2), y1 = y(i), y2 = y(i + 1);
          const dPath = x1 === x2 ? `M${x1} ${y1}V${y2}` : `M${x1} ${y1}C${x1} ${(y1 + y2) / 2} ${x2} ${(y1 + y2) / 2} ${x2} ${y2}`;
          svg += `<path d="${dPath}" stroke="${PALETTE[(lay.slots[s.color] ?? s.color) % PALETTE.length]}" stroke-width="2" fill="none" opacity=".8"/>`;
        }
      });
      shown.forEach((c, i) => {
        const r = lay.rows[i];
        const col = sideColor(c);
        const dim = !commitHit(c) || c.emptyLike ? ' opacity=".35"' : '';
        if (c.side === 'base') svg += `<rect x="${x(r.col) - 5}" y="${y(i) - 5}" width="10" height="10" transform="rotate(45 ${x(r.col)} ${y(i)})" fill="#0f1117" stroke="${col}" stroke-width="2"/>`;
        else if (r.merge) svg += `<circle cx="${x(r.col)}" cy="${y(i)}" r="4.5" fill="#0f1117" stroke="${col}" stroke-width="2.2"${dim}/>`;
        else svg += `<circle cx="${x(r.col)}" cy="${y(i)}" r="5" fill="${col}" stroke="#0f1117" stroke-width="2"${dim}/>`;
      });

      const q = st.q;
      const rows = shown.map((c) => {
        const hit = commitHit(c);
        const tag = c.side === 'base' ? '<span class="cmp-tag base">Basis</span>' : `<span class="cmp-tag" style="--c:${sideColor(c)}">${c.side === 'a' ? 'A' : 'B'}</span>`;
        const empty = c.emptyLike ? `<span class="empty-badge" title="Dateistand identisch mit ${short(c.emptyLike)} – bringt keine Änderungen">≡ leer</span>` : '';
        const cls = ['cmp-row', c.side === 'base' ? 'base' : '', q && hit && c.side !== 'base' ? 'hit' : '', q && !hit ? 'miss' : '', c.emptyLike ? 'empty' : ''].join(' ');
        return `<div class="${cls}" data-jump="${esc(c.hash)}" title="${esc(c.subject)}\n${short(c.hash)} · ${esc(c.author)} · ${esc(opts.relTime(c.time))}">${tag}<span class="cmp-subj">${mark(c.subject, q)}</span>${empty}<span class="cmp-meta mono">${short(c.hash)}</span></div>`;
      }).join('');

      const more = d.commits.length > MAX_ROWS || d.truncated ? `<p class="muted">Nur die ersten ${MAX_ROWS} Commits dargestellt.</p>` : '';
      return `<div class="cmp-graph" style="--gw:${gw}px"><svg width="${gw}" height="${shown.length * ROW}">${svg}</svg><div class="cmp-rows">${rows}</div></div>${more}`;
    }

    function filesHtml(fileHits) {
      const d = st.data;
      if (!d.files.length) return '<p class="muted">Keine Dateiunterschiede – der Dateistand ist identisch.</p>';
      const q = st.q;
      const shown = q ? fileHits.filter((h) => h.inPath || h.inDiff) : fileHits;
      if (!shown.length) return '<p class="muted">Keine Datei passt zur Suche.</p>';
      const head = `<p class="cmp-dir muted">Grün: steht so in <b>A</b> · rot: steht so in <b>B</b>.</p>`;
      const items = shown.map(({ f, i, inDiff }) => {
        // Bei wenigen Treffern im Diff automatisch aufklappen, außer der Nutzer hat zugeklappt
        const open = st.open.has(i) || (q && inDiff > 0 && shown.length <= 3 && !st.closed.has(i));
        return fileHtml(f, {
          i, open, q,
          diff: open ? diffHtml(patchFor(f, i), q) : '',
          extra: q && inDiff ? `<span class="badge">${inDiff}× im Diff</span>` : '',
        });
      }).join('');
      return head + items + (d.patchTruncated ? '<p class="muted">Diff sehr groß – nur teilweise geladen.</p>' : '');
    }

    // Zuletzt verwendetes Ziel direkt wieder vergleichen
    const last = opts.getTarget?.();
    if (last && last !== opts.baseLabel && (names.includes(last) || /^[0-9a-f]{7,64}$/.test(last))) run(last);

    return { run };
  }

  window.Compare = { mount, fileHtml, diffHtml };
})();
