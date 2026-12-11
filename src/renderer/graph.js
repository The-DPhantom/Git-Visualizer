/*
 * Lane-Layout für den Commit-Graphen.
 *
 * Eingabe: Commits in --date-order (Kinder immer vor Eltern).
 * Ausgabe pro Zeile: Spalte und Farbe des Knotens sowie die Liniensegmente,
 * die von dieser Zeile zur nächsten führen.
 */
(function (root) {
  'use strict';

  const PALETTE = [
    '#4f9dff', // blau
    '#f2994a', // orange
    '#3ecf8e', // grün
    '#e15aa5', // pink
    '#b48cff', // lila
    '#f2c94c', // gelb
    '#2dd4d4', // türkis
    '#ff6b6b', // rot
    '#9bd34c', // limette
    '#c9a27e', // sand
  ];

  function computeLayout(commits) {
    const index = new Map();
    commits.forEach((c, i) => index.set(c.hash, i));

    const lanes = []; // Hash des erwarteten Commits je Spur (oder null)
    const laneColor = []; // Farbindex je Spur
    let sources = []; // je Spur: Liste {x, color} der Startpunkte in der vorigen Zeile
    let colorCounter = 0;
    let maxCol = 0;

    const rows = new Array(commits.length);

    const freeSlot = () => {
      const i = lanes.indexOf(null);
      return i === -1 ? lanes.length : i;
    };

    for (let i = 0; i < commits.length; i++) {
      const c = commits[i];
      let col = lanes.indexOf(c.hash);
      const isNewLane = col === -1;
      if (isNewLane) col = freeSlot();

      // Segmente der vorigen Zeile zu dieser Zeile abschließen
      if (i > 0) {
        const segs = rows[i - 1].segments;
        for (let j = 0; j < lanes.length; j++) {
          if (lanes[j] == null) continue;
          const target = lanes[j] === c.hash ? col : j;
          for (const s of sources[j] || []) segs.push({ x1: s.x, x2: target, color: s.color });
        }
      }

      if (isNewLane) {
        lanes[col] = c.hash;
        laneColor[col] = colorCounter++;
      }
      const color = laneColor[col];

      // Andere Spuren, die auf diesen Commit zeigen, enden hier (Verzweigungspunkt)
      for (let j = 0; j < lanes.length; j++) {
        if (j !== col && lanes[j] === c.hash) lanes[j] = null;
      }

      // Neue Startpunkte: durchlaufende Spuren starten bei sich selbst
      sources = lanes.map((h, j) => (h == null ? null : [{ x: j, color: laneColor[j] }]));
      sources[col] = null;
      lanes[col] = null;

      const stubs = []; // Eltern außerhalb des geladenen Bereichs
      c.parents.forEach((p, pi) => {
        if (!index.has(p)) {
          stubs.push({ color: pi === 0 ? color : color + pi });
          return;
        }
        const existing = lanes.indexOf(p);
        if (pi === 0) {
          if (existing !== -1) {
            // Elternteil wird bereits von einer anderen Spur erwartet -> einmünden
            sources[existing].push({ x: col, color });
          } else {
            lanes[col] = p;
            sources[col] = [{ x: col, color }];
          }
        } else if (existing !== -1) {
          sources[existing].push({ x: col, color: laneColor[existing] });
        } else {
          const m = freeSlot();
          lanes[m] = p;
          laneColor[m] = colorCounter++;
          sources[m] = [{ x: col, color: laneColor[m] }];
        }
      });

      // Spuren am Ende kürzen
      while (lanes.length && lanes[lanes.length - 1] == null) {
        lanes.pop();
        sources.pop();
      }

      maxCol = Math.max(maxCol, col, lanes.length - 1);
      rows[i] = { col, color, segments: [], stubs, merge: c.parents.length > 1 };
    }

    // Offene Spuren nach der letzten Zeile als kurze Fortsetzung zeigen
    if (rows.length) {
      const last = rows[rows.length - 1];
      for (let j = 0; j < lanes.length; j++) {
        if (lanes[j] == null) continue;
        for (const s of sources[j] || []) last.segments.push({ x1: s.x, x2: j, color: s.color, tail: true });
      }
    }

    return { rows, maxCol, palette: PALETTE };
  }

  const BASE_NAMES = ['main', 'master', 'trunk', 'develop', 'dev'];

  /** Wählt den Hauptbranch, der Spalte 0 bekommt. */
  function pickBase(branches, head) {
    for (const n of BASE_NAMES) {
      const b = branches.find((x) => !x.remote && x.name === n);
      if (b) return b;
    }
    for (const n of BASE_NAMES) {
      const b = branches.find((x) => x.remote && x.name.replace(/^[^/]+\//, '') === n);
      if (b) return b;
    }
    return branches.find((x) => !x.remote && x.name === head) || branches[0] || null;
  }

  /**
   * Branch-Spuren-Layout: Jeder Branch bekommt eine eigene Spur, die an seinem
   * Abzweigpunkt vom Elternbranch abgeht – auch bei linearer Historie.
   * Commits gehören dem ersten Branch (Hauptbranch zuerst), dessen
   * First-Parent-Kette sie erreicht.
   */
  function computeBranchLayout(commits, branches = [], head = '') {
    const n = commits.length;
    const index = new Map();
    commits.forEach((c, i) => index.set(c.hash, i));
    const owner = new Int32Array(n).fill(-1);
    const chains = []; // { rows:[], name }

    const claim = (startRow, name) => {
      if (owner[startRow] !== -1) return;
      const id = chains.length;
      const ch = { id, rows: [], name };
      let i = startRow;
      while (i != null && owner[i] === -1) {
        owner[i] = id;
        ch.rows.push(i);
        const p = commits[i].parents[0];
        i = p != null ? index.get(p) : undefined;
      }
      chains.push(ch);
    };

    const visible = branches.filter((b) => index.has(b.hash));
    const base = pickBase(visible, head);
    if (base) claim(index.get(base.hash), base.name);
    // Lokale vor Remote-Branches, ältere Tips zuerst (so zweigen neuere von älteren ab)
    const rest = visible
      .filter((b) => b !== base)
      .sort((a, b) => (a.remote - b.remote) || (index.get(b.hash) - index.get(a.hash)));
    for (const b of rest) claim(index.get(b.hash), b.name);
    for (let i = 0; i < n; i++) if (owner[i] === -1) claim(i, null);

    // Ausdehnung jeder Spur bestimmen
    for (const ch of chains) {
      ch.tip = ch.rows[0];
      ch.last = ch.rows[ch.rows.length - 1];
      const p = commits[ch.last].parents[0];
      ch.forkRow = p != null && index.has(p) ? index.get(p) : -1;
      ch.missingParent = p != null && !index.has(p);
      ch.mergeTop = ch.tip;
    }
    // Merges aus anderen Spuren ziehen die Spur nach oben
    for (let i = 0; i < n; i++) {
      const ps = commits[i].parents;
      for (let k = 1; k < ps.length; k++) {
        const r = index.get(ps[k]);
        if (r == null) continue;
        const ch = chains[owner[r]];
        if (ch.id !== owner[i] && i < ch.mergeTop) ch.mergeTop = i;
      }
    }

    // Spalten vergeben: Hauptbranch in 0, Rest per Intervall-Packing
    const colIntervals = []; // je Spalte Liste [top,bottom]
    const fits = (c, top, bottom) => !(colIntervals[c] || []).some(([t, b]) => !(bottom < t || top > b));
    const order = chains.slice(1).sort((a, b) => a.mergeTop - b.mergeTop || a.id - b.id);
    if (chains.length) {
      chains[0].col = 0;
      colIntervals[0] = [[chains[0].mergeTop, n]];
    }
    let maxCol = 0;
    for (const ch of order) {
      const top = ch.mergeTop;
      const bottom = ch.forkRow !== -1 ? ch.forkRow : ch.last;
      let c = 1;
      while (!fits(c, top, bottom)) c++;
      (colIntervals[c] = colIntervals[c] || []).push([top, bottom]);
      ch.col = c;
      maxCol = Math.max(maxCol, c);
    }
    chains.forEach((ch, i) => { ch.color = i; });

    const rows = commits.map((c, i) => {
      const ch = chains[owner[i]];
      return { col: ch.col, color: ch.color, segments: [], stubs: [], merge: c.parents.length > 1, lane: ch.name };
    });

    for (const ch of chains) {
      // senkrechte Linie in der eigenen Spalte: ab dem obersten Merge (bzw. Tip)
      // bis kurz vor den Abzweigpunkt
      const start = ch.mergeTop < ch.tip ? ch.mergeTop + 1 : ch.tip;
      const end = ch.forkRow !== -1 ? ch.forkRow - 1 : ch.last;
      for (let i = start; i < end; i++) rows[i].segments.push({ x1: ch.col, x2: ch.col, color: ch.color });
      // Abzweigung: in die Spur des Eltern-Commits einmünden
      if (ch.forkRow !== -1) {
        const pc = rows[ch.forkRow].col;
        rows[ch.forkRow - 1].segments.push({ x1: ch.col, x2: pc, color: ch.color });
      } else if (ch.missingParent) {
        rows[ch.last].stubs.push({ color: ch.color });
      }
    }
    // Merge-Kanten
    for (let i = 0; i < n; i++) {
      const ps = commits[i].parents;
      for (let k = 1; k < ps.length; k++) {
        const r = index.get(ps[k]);
        if (r == null) { rows[i].stubs.push({ color: rows[i].color + k }); continue; }
        const ch = chains[owner[r]];
        if (ch.id === owner[i]) continue;
        rows[i].segments.push({ x1: rows[i].col, x2: ch.col, color: ch.color });
      }
    }

    return { rows, maxCol, palette: PALETTE, baseName: base ? base.name : null };
  }

  /** Hashes entlang der First-Parent-Kette ab einem Tip (innerhalb der geladenen Commits). */
  function firstParentChain(commits, tip) {
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const chain = new Set();
    let cur = byHash.get(tip);
    while (cur && !chain.has(cur.hash)) {
      chain.add(cur.hash);
      cur = byHash.get(cur.parents[0]);
    }
    return chain;
  }

  const api = { computeLayout, computeBranchLayout, firstParentChain, PALETTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GraphLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
