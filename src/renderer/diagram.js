'use strict';

/*
 * Diagramm-Ansicht: der Commit-Graph als frei zoom- und verschiebbare Fläche.
 * Jeder Commit ist ein Punkt, alle Abzweigungen und Merges als Linien.
 * Nutzt Layout, Farben, Auswahl und Branch-Fokus aus app.js (window.App).
 *
 * Bedienung: Ziehen = verschieben, Mausrad = scrollen, Strg+Mausrad / Pinch = zoomen,
 * Doppelklick = hineinzoomen, Klick auf Punkt = Details, Klick auf Branch-Namen = Fokus.
 */
(() => {
  const $ = (id) => document.getElementById(id);
  const root = $('diagram');
  const canvas = $('dg-canvas');
  const ctx = canvas.getContext('2d');
  const mini = $('dg-mini');
  const mctx = mini.getContext('2d');
  const tip = $('dg-tip');
  const zoomLabel = $('dg-zoom');

  const DEFAULTS = { orient: 'v', rowGap: 26, laneGap: 26, dot: 5, labels: true, texts: true, minimap: true };
  let opt = { ...DEFAULTS };
  try { opt = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('diagramPrefs') || '{}') }; } catch { /* Standardwerte */ }
  const savePrefs = () => localStorage.setItem('diagramPrefs', JSON.stringify(opt));

  const view = { k: 1, tx: 40, ty: 40 };
  const K_MIN = 0.02, K_MAX = 6;
  let W = 0, H = 0, dpr = 1;
  let lastLayout = null;
  let lastRepo = null;
  let labelHits = []; // { x, y, w, h, focus, deleted } in Bildschirmkoordinaten
  let miniCache = null; // { key, img, scale, ox, oy }
  let frame = 0;

  const App = () => window.App;
  const active = () => document.body.classList.contains('diagram-mode');

  // Kompaktmodus (Schalter „Kompakt“): engere Abstände, kleinere Punkte und Schrift
  const compact = () => document.body.classList.contains('compact');
  const CF = () => (compact() ? 0.72 : 1);
  const RG = () => opt.rowGap * CF();
  const LG = () => opt.laneGap * CF();
  const DOT = () => opt.dot * (compact() ? 0.8 : 1);
  const FS = () => (compact() ? 10.5 : 11.5);
  let lastCF = CF();

  // ---------- Koordinaten ----------
  const n = () => App()?.getData()?.commits.length || 0;
  /** Weltkoordinaten eines (ggf. gebrochenen) Zeilen-/Spurwerts. */
  function world(row, col) {
    return opt.orient === 'v'
      ? { x: col * LG(), y: row * RG() }
      : { x: (n() - 1 - row) * RG(), y: col * LG() };
  }
  const toScreen = (p) => ({ x: p.x * view.k + view.tx, y: p.y * view.k + view.ty });
  const S = (row, col) => toScreen(world(row, col));
  /** Bildschirmpunkt -> { row, col } (gebrochen). */
  function screenToRC(sx, sy) {
    const wx = (sx - view.tx) / view.k, wy = (sy - view.ty) / view.k;
    return opt.orient === 'v'
      ? { row: wy / RG(), col: wx / LG() }
      : { row: n() - 1 - wx / RG(), col: wy / LG() };
  }
  function worldSize() {
    const L = App().getLayout();
    const rows = Math.max(n() - 1, 0) * RG();
    const lanes = (L?.maxCol || 0) * LG();
    return opt.orient === 'v' ? { w: lanes, h: rows } : { w: rows, h: lanes };
  }

  // ---------- Ansicht steuern ----------
  function clampK(k) { return Math.min(K_MAX, Math.max(K_MIN, k)); }
  function zoomAt(factor, sx = W / 2, sy = H / 2) {
    const k = clampK(view.k * factor);
    view.tx = sx - ((sx - view.tx) * k) / view.k;
    view.ty = sy - ((sy - view.ty) * k) / view.k;
    view.k = k;
    schedule();
  }
  function fit() {
    const { w, h } = worldSize();
    const pad = 50;
    const top = 80; // Platz für die Werkzeugleiste
    const kx = w > 0 ? (W - pad * 2 - (opt.orient === 'v' && opt.labels ? 160 : 0)) / w : K_MAX;
    const ky = h > 0 ? (H - pad - top) / h : K_MAX;
    view.k = clampK(Math.min(kx, ky, 2));
    view.tx = pad;
    view.ty = top;
    if (opt.orient === 'h') view.tx = Math.max(pad, (W - w * view.k) / 2);
    schedule();
  }
  /** Alle Spuren (Abzweigungen) füllen die Breite bzw. Höhe, Start beim neuesten Commit. */
  function fitLanes() {
    const L = App().getLayout();
    const lanes = Math.max(L?.maxCol || 0, 1) * LG();
    const avail = opt.orient === 'v' ? W - 100 - (opt.labels || opt.texts ? 300 : 0) : H - 200;
    toNewest(clampK(Math.min(3, Math.max(0.3, avail / lanes))));
  }
  /** Zum neuesten Commit (neuester Commit oben bzw. rechts). */
  function toNewest(k = 1) {
    view.k = k;
    if (opt.orient === 'v') { view.tx = 50; view.ty = 80; }
    else {
      const p = world(0, 0);
      view.tx = W - 240 - p.x * k;
      view.ty = 120;
    }
    schedule();
  }
  /** Einen Commit sichtbar machen (bei center immer mittig). */
  function reveal(row, center = false) {
    if (!active()) return;
    const L = App().getLayout();
    if (!L?.rows[row]) return;
    const p = S(row, L.rows[row].col);
    const m = 60;
    if (!center && p.x > m && p.x < W - m && p.y > m && p.y < H - m) return schedule();
    if (view.k < 0.5) view.k = 1;
    const q = world(row, L.rows[row].col);
    view.tx = W / 2 - q.x * view.k;
    view.ty = H / 2 - q.y * view.k;
    schedule();
  }
  /** Abstände/Richtung ändern, ohne den Blickpunkt zu verlieren. */
  function keepCenter(change) {
    const c = screenToRC(W / 2, H / 2);
    change();
    const q = world(c.row, c.col);
    view.tx = W / 2 - q.x * view.k;
    view.ty = H / 2 - q.y * view.k;
    savePrefs();
    miniCache = null;
    schedule();
  }

  // ---------- Zeichnen ----------
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }

  function resize() {
    const r = root.getBoundingClientRect();
    dpr = window.devicePixelRatio || 1;
    W = Math.max(1, Math.floor(r.width));
    H = Math.max(1, Math.floor(r.height));
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
  }

  const ROW_ALPHA_DIM = 0.22;

  function draw() {
    if (!active()) return;
    const A = App();
    const d = A?.getData();
    const L = A?.getLayout();
    if (W !== Math.floor(root.clientWidth) || H !== Math.floor(root.clientHeight)) resize();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    labelHits = [];
    zoomLabel.textContent = `${Math.round(view.k * 100)} %`;
    if (!d || !L || !d.commits.length) return drawMini();

    const ui = A.getUi();
    const hl = ui.highlight;
    const inFocus = (h) => !hl || hl.set.has(h) || hl.cont.has(h) || hl.equiv.has(h);
    const segDim = (froms) => hl && !(froms || []).some((f) => inFocus(d.commits[f].hash));
    const total = d.commits.length;

    // sichtbarer Zeilenbereich
    const corners = [screenToRC(0, 0), screenToRC(W, H)];
    const rMin = Math.max(0, Math.floor(Math.min(corners[0].row, corners[1].row)) - 2);
    const rMax = Math.min(total - 1, Math.ceil(Math.max(corners[0].row, corners[1].row)) + 2);
    const r = Math.max(1.5, DOT() * Math.min(view.k, 1.6));
    const lw = Math.max(1, Math.min(3.2, 2 * Math.sqrt(view.k)));

    // --- Linien ---
    ctx.lineCap = 'round';
    const path = (row, s, tail) => {
      const a = S(row, s.x1);
      if (tail) {
        const b = S(row + 0.7, s.x2);
        const a2 = S(row, s.x2);
        ctx.moveTo(a2.x, a2.y); ctx.lineTo(b.x, b.y);
        return;
      }
      const b = S(row + 1, s.x2);
      ctx.moveTo(a.x, a.y);
      if (s.x1 === s.x2) ctx.lineTo(b.x, b.y);
      else {
        const c1 = S(row + 0.5, s.x1), c2 = S(row + 0.5, s.x2);
        ctx.bezierCurveTo(c1.x, c1.y, c2.x, c2.y, b.x, b.y);
      }
    };
    for (const pass of ['dim', 'normal']) {
      const groups = new Map();
      for (let i = Math.max(0, rMin - 1); i <= rMax; i++) {
        const row = L.rows[i];
        for (const s of row.segments) {
          const dim = segDim(s.froms);
          if ((pass === 'dim') !== !!dim) continue;
          const key = `${s.color}|${s.tail ? 1 : 0}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push([i, s]);
        }
        if (pass === 'normal') {
          for (const st of row.stubs) {
            const key = `${st.color}|1`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push([i, { x1: row.col, x2: row.col, color: st.color }]);
          }
        }
      }
      for (const [key, list] of groups) {
        const [color, tail] = key.split('|');
        ctx.beginPath();
        for (const [i, s] of list) path(i, s, tail === '1');
        ctx.strokeStyle = A.colorOf(Number(color));
        ctx.globalAlpha = pass === 'dim' ? 0.18 : tail === '1' ? 0.6 : 1;
        ctx.lineWidth = pass === 'normal' && hl && tail !== '1' ? lw * 1.4 : lw;
        ctx.setLineDash(pass === 'dim' || tail === '1' ? [4, 3] : []);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;

    // --- Punkte (bei sehr kleinem Zoom nur Auswahl, HEAD und Branch-Spitzen) ---
    const BG = '#0f1117';
    const circle = (x, y, rad) => { ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); };
    const sparse = RG() * view.k < 2.5;
    for (let i = rMin; i <= rMax; i++) {
      const row = L.rows[i];
      const c = d.commits[i];
      if (sparse && i !== ui.selected && !c.refs.length) continue;
      const p = S(i, row.col);
      if (p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > H + 20) continue;
      const col = A.colorOf(row.color);
      ctx.globalAlpha = inFocus(c.hash) ? 1 : 0.3;
      if (hl?.cont.has(c.hash)) {
        circle(p.x, p.y, r + 4);
        ctx.fillStyle = '#e879f933'; ctx.fill();
        ctx.strokeStyle = '#e879f9'; ctx.lineWidth = 1.6; ctx.stroke();
      }
      if (ui.matches?.has(i)) {
        circle(p.x, p.y, r + 5);
        ctx.strokeStyle = '#f9e04b'; ctx.lineWidth = 2; ctx.stroke();
      }
      const isHead = c.refs.some((x) => x.type === 'head');
      if (isHead) {
        circle(p.x, p.y, r + 3.5);
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      circle(p.x, p.y, r);
      if (row.merge) {
        ctx.fillStyle = BG; ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = Math.max(1.5, r * 0.45); ctx.stroke();
      } else {
        ctx.fillStyle = col; ctx.fill();
        if (r > 3) { ctx.strokeStyle = BG; ctx.lineWidth = 1.5; ctx.stroke(); }
      }
      const forked = A.forksAt(c.hash);
      if (forked.length && r > 2.5) {
        circle(p.x, p.y, r + 4);
        ctx.setLineDash([3, 2]);
        ctx.strokeStyle = A.branchColor(forked[0]); ctx.lineWidth = 1.4; ctx.stroke();
        ctx.setLineDash([]);
      }
      if (i === ui.selected) {
        ctx.globalAlpha = 1;
        circle(p.x, p.y, r + 7);
        ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;

    // --- Beschriftungen ---
    drawLabels(d, L, ui, rMin, rMax, r, inFocus);
    drawMini();
  }

  function roundRect(x, y, w, h, rad) {
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  function fitText(text, maxW) {
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
    }
    return lo ? text.slice(0, lo) + '…' : '';
  }

  function drawLabels(d, L, ui, rMin, rMax, r, inFocus) {
    const A = App();
    const pitch = RG() * view.k; // Abstand zweier Commits auf dem Bildschirm
    const showTexts = opt.texts && (opt.orient === 'v' ? pitch >= 15 : pitch >= 90);
    if (!opt.labels && !showTexts) return;
    ctx.font = `600 ${FS()}px "Segoe UI", system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    const taken = []; // belegte Rechtecke
    const free = (x, y, w, h) => !taken.some((t) => x < t.x + t.w && x + w > t.x && y < t.y + t.h && y + h > t.y);
    // rechter Rand des Graphen (vertikal): dort beginnt die Textspalte
    const graphRight = view.tx + (L.maxCol * LG()) * view.k + r + 14;

    for (let i = rMin; i <= rMax; i++) {
      const row = L.rows[i];
      const c = d.commits[i];
      const p = S(i, row.col);
      if (p.x < -400 || p.x > W + 50 || p.y < -30 || p.y > H + 30) continue;
      ctx.globalAlpha = inFocus(c.hash) ? 1 : 0.35;
      const pills = [];
      if (opt.labels) {
        for (const ref of c.refs) {
          if (ref.type === 'remote' && !A.remotesShown()) continue;
          if (ref.type === 'local' || ref.type === 'remote') {
            pills.push({ text: (ref.type === 'remote' ? '☁ ' : ref.current ? '⎇ ' : '') + ref.name, color: A.customColor(ref.name) || A.colorOf(row.color), solid: ref.type === 'local', focus: ref.name });
          } else if (ref.type === 'tag') {
            pills.push({ text: '◆ ' + ref.name, color: '#c3c8d6', solid: false });
          } else if (ref.type === 'head' && ref.detached) {
            pills.push({ text: 'HEAD', color: '#ffffff', solid: false });
          }
        }
        const g = A.ghostAt(c.hash);
        if (g) pills.push({ text: '⌀ ' + g.name + ' (gelöscht)', color: A.colorOf(row.color), solid: false, dashed: true, deleted: g.name });
      }
      // Pillen rechts neben (vertikal) bzw. über (horizontal) dem Punkt
      let x = opt.orient === 'v' ? p.x + r + 8 : p.x - 6;
      let y = opt.orient === 'v' ? p.y : p.y - r - 14;
      for (const pill of pills) {
        const w = Math.min(ctx.measureText(pill.text).width + 14, 260);
        const h = compact() ? 16 : 19;
        const px = opt.orient === 'v' ? x : x;
        if (!free(px, y - h / 2, w, h)) {
          if (opt.orient === 'h') { y -= h + 3; if (!free(px, y - h / 2, w, h)) continue; } else continue;
        }
        taken.push({ x: px, y: y - h / 2, w, h });
        roundRect(px, y - h / 2, w, h, 9);
        if (pill.solid) { ctx.fillStyle = pill.color; ctx.fill(); ctx.fillStyle = '#0f1117'; }
        else {
          ctx.fillStyle = '#0f1117e6'; ctx.fill();
          ctx.setLineDash(pill.dashed ? [3, 2] : []);
          ctx.strokeStyle = pill.color; ctx.lineWidth = 1.2; ctx.stroke(); ctx.setLineDash([]);
          ctx.fillStyle = pill.color;
        }
        ctx.fillText(fitText(pill.text, w - 14), px + 7, y + 0.5);
        if (pill.focus || pill.deleted) labelHits.push({ x: px, y: y - h / 2, w, h, focus: pill.focus, deleted: pill.deleted });
        if (opt.orient === 'v') x += w + 4; else y -= h + 3;
      }
      // Commit-Text
      if (showTexts) {
        ctx.font = `${FS() + 1}px "Segoe UI", system-ui, sans-serif`;
        ctx.fillStyle = row.merge ? '#8b93a7' : '#c9cedb';
        if (opt.orient === 'v') {
          const tx = Math.max(x + 6, graphRight);
          const maxW = W - tx - 10;
          if (maxW > 40 && free(tx, p.y - 8, Math.min(maxW, 300), 16)) {
            ctx.fillText(fitText(c.subject, maxW), tx, p.y + 0.5);
          }
        } else {
          const maxW = pitch - 10;
          ctx.textAlign = 'center';
          ctx.fillText(fitText(c.subject, maxW), p.x, p.y + r + 14);
          ctx.textAlign = 'left';
        }
        ctx.font = `600 ${FS()}px "Segoe UI", system-ui, sans-serif`;
      }
    }
    ctx.globalAlpha = 1;
  }

  // ---------- Minikarte ----------
  function drawMini() {
    mini.classList.toggle('hidden', !opt.minimap);
    if (!opt.minimap) return;
    const A = App();
    const d = A?.getData();
    const L = A?.getLayout();
    const MW = 200, MH = 130;
    const mdpr = window.devicePixelRatio || 1;
    if (mini.width !== MW * mdpr) { mini.width = MW * mdpr; mini.height = MH * mdpr; mini.style.width = `${MW}px`; mini.style.height = `${MH}px`; }
    mctx.setTransform(mdpr, 0, 0, mdpr, 0, 0);
    mctx.clearRect(0, 0, MW, MH);
    if (!d || !L || !d.commits.length) return;
    const { w, h } = worldSize();
    const pad = 8;
    const scale = Math.min((MW - pad * 2) / Math.max(w, 1), (MH - pad * 2) / Math.max(h, 1));
    const ox = (MW - w * scale) / 2, oy = (MH - h * scale) / 2;
    const key = `${d.commits.length}|${L.rows.length}|${opt.orient}|${RG()}|${LG()}|${A.getUi().highlight?.name || ''}`;
    if (!miniCache || miniCache.layout !== L || miniCache.key !== key) {
      const off = document.createElement('canvas');
      off.width = MW * mdpr; off.height = MH * mdpr;
      const o = off.getContext('2d');
      o.setTransform(mdpr, 0, 0, mdpr, 0, 0);
      L.rows.forEach((row, i) => {
        const q = world(i, row.col);
        o.fillStyle = A.colorOf(row.color);
        o.fillRect(ox + q.x * scale - 1, oy + q.y * scale - 1, 2, 2);
      });
      miniCache = { key, layout: L, img: off };
    }
    mctx.drawImage(miniCache.img, 0, 0, MW, MH);
    miniCache.scale = scale; miniCache.ox = ox; miniCache.oy = oy;
    // sichtbarer Ausschnitt
    let vx = ox + (-view.tx / view.k) * scale, vy = oy + (-view.ty / view.k) * scale;
    let vw = (W / view.k) * scale, vh = (H / view.k) * scale;
    // Mindestgröße, damit der Ausschnitt auch stark hineingezoomt sichtbar bleibt
    if (vw < 8) { vx -= (8 - vw) / 2; vw = 8; }
    if (vh < 8) { vy -= (8 - vh) / 2; vh = 8; }
    mctx.strokeStyle = '#4f9dff'; mctx.lineWidth = 1.5;
    mctx.fillStyle = '#4f9dff1a';
    mctx.fillRect(vx, vy, vw, vh);
    mctx.strokeRect(vx, vy, vw, vh);
  }

  function miniJump(e) {
    if (!miniCache?.scale) return;
    const rect = mini.getBoundingClientRect();
    const wx = (e.clientX - rect.left - miniCache.ox) / miniCache.scale;
    const wy = (e.clientY - rect.top - miniCache.oy) / miniCache.scale;
    view.tx = W / 2 - wx * view.k;
    view.ty = H / 2 - wy * view.k;
    schedule();
  }

  // ---------- Treffer ----------
  function hitNode(sx, sy) {
    const L = App()?.getLayout();
    if (!L) return -1;
    const rc = screenToRC(sx, sy);
    const r = Math.max(1.5, DOT() * Math.min(view.k, 1.6));
    let best = -1, bestD = Math.max(r + 5, 9);
    for (let i = Math.max(0, Math.floor(rc.row) - 2); i <= Math.min(L.rows.length - 1, Math.ceil(rc.row) + 2); i++) {
      const p = S(i, L.rows[i].col);
      const dd = Math.hypot(p.x - sx, p.y - sy);
      if (dd < bestD) { bestD = dd; best = i; }
    }
    return best;
  }
  const hitLabel = (sx, sy) => labelHits.find((h) => sx >= h.x && sx <= h.x + h.w && sy >= h.y && sy <= h.y + h.h);

  function showTip(i, sx, sy) {
    const A = App();
    const c = A.getData().commits[i];
    const own = A.ownerOf(c.hash);
    tip.innerHTML = `<b>${A.esc(c.subject)}</b><div class="muted">${A.short(c.hash)} · ${A.esc(c.author)} · ${A.esc(new Date(c.time).toLocaleString('de-DE'))}</div>${own ? `<div class="muted">Branch: ${A.esc(own.name)}${own.deleted ? ' (gelöscht)' : ''}</div>` : ''}`;
    tip.classList.remove('hidden');
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    tip.style.left = `${Math.min(sx + 14, W - tw - 8)}px`;
    tip.style.top = `${sy + 14 + th > H ? sy - th - 10 : sy + 14}px`;
  }

  // ---------- Eingaben ----------
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { x: e.clientX, y: e.clientY, tx: view.tx, ty: view.ty, moved: false };
    tip.classList.add('hidden');
  });
  canvas.addEventListener('pointermove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    if (drag) {
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      canvas.classList.add('grabbing');
      view.tx = drag.tx + dx;
      view.ty = drag.ty + dy;
      schedule();
      return;
    }
    const lab = hitLabel(sx, sy);
    const i = lab ? -1 : hitNode(sx, sy);
    canvas.style.cursor = lab || i >= 0 ? 'pointer' : '';
    if (i >= 0) showTip(i, sx, sy); else tip.classList.add('hidden');
  });
  canvas.addEventListener('pointerup', (e) => {
    const was = drag;
    drag = null;
    canvas.classList.remove('grabbing');
    if (!was || was.moved || e.button !== 0) return;
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    const lab = hitLabel(sx, sy);
    if (lab) return App().focusByName(lab.focus || lab.deleted);
    const i = hitNode(sx, sy);
    if (i >= 0) App().selectRow(i);
  });
  canvas.addEventListener('pointerleave', () => tip.classList.add('hidden'));
  canvas.addEventListener('dblclick', (e) => {
    const rect = canvas.getBoundingClientRect();
    if (hitNode(e.clientX - rect.left, e.clientY - rect.top) >= 0) return;
    zoomAt(e.shiftKey ? 0.5 : 2, e.clientX - rect.left, e.clientY - rect.top);
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    tip.classList.add('hidden');
    const rect = canvas.getBoundingClientRect();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? H : 1;
    if (e.ctrlKey || e.metaKey) {
      zoomAt(Math.exp(-e.deltaY * unit * 0.0025), e.clientX - rect.left, e.clientY - rect.top);
    } else if (e.shiftKey && !e.deltaX) {
      view.tx -= e.deltaY * unit;
      schedule();
    } else {
      view.tx -= e.deltaX * unit;
      view.ty -= e.deltaY * unit;
      schedule();
    }
  }, { passive: false });

  let miniDrag = false;
  mini.addEventListener('pointerdown', (e) => { miniDrag = true; mini.setPointerCapture(e.pointerId); miniJump(e); });
  mini.addEventListener('pointermove', (e) => { if (miniDrag) miniJump(e); });
  mini.addEventListener('pointerup', () => { miniDrag = false; });

  document.addEventListener('keydown', (e) => {
    if (!active() || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName)) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    const step = 80;
    switch (e.key) {
      case '+': case '=': zoomAt(1.25); break;
      case '-': zoomAt(0.8); break;
      case '0': fit(); break;
      case 'Home': toNewest(view.k); break;
      case 'b': case 'B': fitLanes(); break;
      case 'ArrowLeft': view.tx += step; schedule(); break;
      case 'ArrowRight': view.tx -= step; schedule(); break;
      default: return;
    }
    e.preventDefault();
  });

  // ---------- Werkzeugleiste ----------
  $('dg-zoom-in').addEventListener('click', () => zoomAt(1.25));
  $('dg-zoom-out').addEventListener('click', () => zoomAt(0.8));
  zoomLabel.addEventListener('click', () => zoomAt(1 / view.k));
  $('dg-fit').addEventListener('click', fit);
  $('dg-newest').addEventListener('click', () => toNewest(view.k));
  $('dg-fitlanes').addEventListener('click', fitLanes);
  const orientBtns = root.querySelectorAll('[data-orient]');
  const syncControls = () => {
    orientBtns.forEach((b) => b.classList.toggle('active', b.dataset.orient === opt.orient));
    for (const k of ['rowGap', 'laneGap', 'dot']) {
      const el = $(`dg-${k}`);
      el.value = opt[k];
      $(`dg-${k}-v`).textContent = opt[k];
    }
    for (const k of ['labels', 'texts', 'minimap']) $(`dg-${k}`).checked = opt[k];
  };
  orientBtns.forEach((b) => b.addEventListener('click', () => {
    if (opt.orient === b.dataset.orient) return;
    keepCenter(() => { opt.orient = b.dataset.orient; });
    syncControls();
  }));
  for (const k of ['rowGap', 'laneGap', 'dot']) {
    $(`dg-${k}`).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $(`dg-${k}-v`).textContent = v;
      keepCenter(() => { opt[k] = v; });
    });
  }
  for (const k of ['labels', 'texts', 'minimap']) {
    $(`dg-${k}`).addEventListener('change', (e) => { opt[k] = e.target.checked; savePrefs(); schedule(); });
  }
  $('dg-reset').addEventListener('click', () => {
    keepCenter(() => { opt = { ...DEFAULTS, orient: opt.orient }; });
    syncControls();
  });
  const panel = $('dg-panel');
  $('dg-adjust').addEventListener('click', () => panel.classList.toggle('hidden'));
  syncControls();

  new ResizeObserver(() => { if (active()) { resize(); schedule(); } }).observe(root);

  // ---------- Schnittstelle für app.js ----------
  window.Diagram = {
    /** Neu zeichnen; bei neuem Repository/erstem Anzeigen auf den neuesten Commit springen. */
    render() {
      if (!active()) return;
      const A = App();
      const L = A?.getLayout();
      const repo = A?.getRepo();
      if (L !== lastLayout) miniCache = null;
      // Kompaktmodus umgeschaltet: Abstände ändern sich; oben links (unter der Werkzeugleiste)
      // bleibt stehen, was dort war – dort beginnt der Graph mit dem neuesten Commit
      const cf = CF();
      if (lastCF !== cf) {
        const r = cf / lastCF;
        const ax = 50, ay = 80;
        view.tx = ax - (ax - view.tx) * r;
        view.ty = ay - (ay - view.ty) * r;
        lastCF = cf;
        miniCache = null;
      }
      if (repo !== lastRepo && L) {
        lastRepo = repo;
        resize();
        toNewest();
      }
      lastLayout = L;
      schedule();
    },
    show() {
      resize();
      this.render();
    },
    reveal,
    /** aktueller Ausschnitt (zum Debuggen) */
    get view() { return { ...view, W, H }; },
  };
  // app.js kann schon Daten geladen haben, bevor dieses Skript läuft
  if (active()) window.Diagram.show();
})();
