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

  const api = { computeLayout, firstParentChain, PALETTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GraphLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
