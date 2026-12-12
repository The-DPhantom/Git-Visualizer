/*
 * Lane-Layout für den Commit-Graphen.
 *
 * Eingabe: Commits in --date-order (Kinder immer vor Eltern).
 * Ausgabe pro Zeile: Spalte und Farbe des Knotens sowie die Liniensegmente,
 * die von dieser Zeile zur nächsten führen.
 */
(function (root) {
  'use strict';

  // Gut unterscheidbare Farben (Farbton und Helligkeit gestreut)
  const PALETTE = [
    '#4f9dff', // blau
    '#ff9f43', // orange
    '#3ecf8e', // grün
    '#e056fd', // magenta
    '#f9e04b', // gelb
    '#ff5c5c', // rot
    '#22d3ee', // türkis
    '#8c7bff', // violett
    '#a3e635', // limette
    '#ff9ecd', // rosa
  ];

  /** Farbton (0–360) und Helligkeit (0–1) einer Hex-Farbe. */
  function hueLight(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
    }
    return { h: (h * 60 + 360) % 360, l: (max + min) / 2 };
  }
  const simHL = (a, b) => {
    const dh = Math.min(Math.abs(a.h - b.h), 360 - Math.abs(a.h - b.h)) / 180;
    return Math.max(0, 1 - dh * 1.6 - Math.abs(a.l - b.l) * 1.5);
  };
  /** Ähnlichkeit zweier Hex-Farben: 1 = gleich, 0 = deutlich verschieden. */
  const similarity = (a, b) => simHL(hueLight(a), hueLight(b));
  const HL = PALETTE.map(hueLight);
  const SIMILAR = HL.map((a) => HL.map((b) => simHL(a, b)));

  function computeLayout(commits) {
    const index = new Map();
    commits.forEach((c, i) => index.set(c.hash, i));

    const lanes = []; // Hash des erwarteten Commits je Spur (oder null)
    const laneColor = []; // Farbindex je Spur
    // je Spur: Zeilen der Kind-Commits, zu denen die Linie gehört (für Branch-Fokus)
    const laneFroms = [];
    let sources = []; // je Spur: Liste {x, color, froms} der Startpunkte in der vorigen Zeile
    let colorCounter = 0;
    let maxCol = 0;
    // Farbindex -> Palettenplatz. Neue Spuren bekommen eine Farbe, die sich von den
    // gerade sichtbaren Spuren (vor allem den Nachbarn) deutlich unterscheidet.
    const slots = [];
    const lastUsed = new Array(PALETTE.length).fill(-1);
    const newColor = (col) => {
      const active = [];
      for (let j = 0; j < lanes.length; j++) {
        if (lanes[j] != null && j !== col && laneColor[j] != null) active.push({ s: slots[laneColor[j]], near: Math.abs(j - col) <= 1 });
      }
      let best = 0;
      let bestScore = Infinity;
      for (let s = 0; s < PALETTE.length; s++) {
        let score = (lastUsed[s] + 1) / (colorCounter + 1); // lange nicht benutzt = besser
        for (const a of active) {
          if (a.s === s) score += 100;
          score += SIMILAR[s][a.s] * (a.near ? 20 : 4);
        }
        if (score < bestScore) { bestScore = score; best = s; }
      }
      const idx = colorCounter++;
      slots[idx] = best;
      lastUsed[best] = idx;
      return idx;
    };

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
          for (const s of sources[j] || []) segs.push({ x1: s.x, x2: target, color: s.color, froms: s.froms });
        }
      }

      if (isNewLane) {
        lanes[col] = c.hash;
        laneColor[col] = newColor(col);
      }
      const color = laneColor[col];

      // Andere Spuren, die auf diesen Commit zeigen, enden hier (Verzweigungspunkt)
      for (let j = 0; j < lanes.length; j++) {
        if (j !== col && lanes[j] === c.hash) lanes[j] = null;
      }

      // Neue Startpunkte: durchlaufende Spuren starten bei sich selbst
      sources = lanes.map((h, j) => (h == null ? null : [{ x: j, color: laneColor[j], froms: laneFroms[j] }]));
      sources[col] = null;
      lanes[col] = null;

      const own = [i];
      const stubs = []; // Eltern außerhalb des geladenen Bereichs
      c.parents.forEach((p, pi) => {
        if (!index.has(p)) {
          stubs.push({ color: pi === 0 ? color : color + pi, froms: own });
          return;
        }
        const existing = lanes.indexOf(p);
        if (pi === 0) {
          if (existing !== -1) {
            // Elternteil wird bereits von einer anderen Spur erwartet -> einmünden
            sources[existing].push({ x: col, color, froms: own });
            laneFroms[existing] = laneFroms[existing].concat(i);
          } else {
            lanes[col] = p;
            laneFroms[col] = own;
            sources[col] = [{ x: col, color, froms: own }];
          }
        } else if (existing !== -1) {
          sources[existing].push({ x: col, color: laneColor[existing], froms: own });
          laneFroms[existing] = laneFroms[existing].concat(i);
        } else {
          const m = freeSlot();
          lanes[m] = p;
          laneColor[m] = newColor(m);
          laneFroms[m] = own;
          sources[m] = [{ x: col, color: laneColor[m], froms: own }];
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
        for (const s of sources[j] || []) last.segments.push({ x1: s.x, x2: j, color: s.color, froms: s.froms, tail: true });
      }
    }

    return { rows, maxCol, palette: PALETTE, slots };
  }

  /** Alle Vorfahren eines Commits inkl. ihm selbst (innerhalb der geladenen Commits). */
  function ancestors(commits, tip) {
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const set = new Set();
    const stack = [tip];
    while (stack.length) {
      const h = stack.pop();
      if (set.has(h) || !byHash.has(h)) continue;
      set.add(h);
      for (const p of byHash.get(h).parents) stack.push(p);
    }
    return set;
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

  const ROOT_NAMES = new Set(['main', 'master', 'trunk']);

  /** Name ohne Remote-Präfix ("origin/feature/x" -> "feature/x"). */
  function plainName(b) {
    return b.remote ? b.name.slice(b.name.indexOf('/') + 1) : b.name;
  }

  /**
   * Ermittelt für jeden Branch, wo er abgezweigt wurde.
   *
   * Heuristik: Man folgt der First-Parent-Kette des Branches ab seiner Spitze.
   * Der erste Commit, der auch auf der First-Parent-Kette eines anderen Branches
   * liegt, ist der Abzweigpunkt. Branches, die selbst auf diesem Branch aufbauen
   * (seine Spitze enthalten), und das Gegenstück (main <-> origin/main) zählen nicht.
   *
   * Rückgabe:
   *   forks:      Map Branchname -> { from, at, ahead } | { root:true } | { unknown:true }
   *   forkPoints: Map Commit-Hash -> [Branchnamen, die dort abzweigen]
   */
  function computeForks(commits, branches, head) {
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const cands = branches.filter((b) => byHash.has(b.hash));

    const hasRootName = cands.some((b) => ROOT_NAMES.has(plainName(b)));
    const isRoot = (b) => (hasRootName ? ROOT_NAMES.has(plainName(b)) : !b.remote && b.name === head);

    // Für jeden Commit: welche Branches haben ihn auf ihrer First-Parent-Kette?
    const onChain = new Map();
    const chains = new Map();
    for (const b of cands) {
      const chain = [];
      const seen = new Set();
      let cur = byHash.get(b.hash);
      while (cur && !seen.has(cur.hash)) {
        seen.add(cur.hash);
        chain.push(cur.hash);
        let list = onChain.get(cur.hash);
        if (!list) onChain.set(cur.hash, (list = []));
        list.push({ b, i: chain.length - 1 });
        cur = byHash.get(cur.parents[0]);
      }
      chains.set(b.name, chain);
    }

    // Bevorzugt: Hauptbranch, dann der Branch, dessen Spitze am nächsten liegt, dann lokal vor remote
    const rank = (e) => (isRoot(e.b) ? 0 : 1e6) + e.i * 2 + (e.b.remote ? 1 : 0);
    const forks = new Map();
    const forkPoints = new Map();

    for (const b of cands) {
      if (isRoot(b)) {
        forks.set(b.name, { root: true });
        continue;
      }
      const plain = plainName(b);
      const buildsOnB = new Set((onChain.get(b.hash) || []).map((e) => e.b.name));
      const chain = chains.get(b.name);
      let found = null;
      for (let i = 1; i < chain.length && !found; i++) {
        const others = (onChain.get(chain[i]) || []).filter(
          (e) => e.b.name !== b.name && plainName(e.b) !== plain && !buildsOnB.has(e.b.name)
        );
        if (others.length) {
          others.sort((p, q) => rank(p) - rank(q));
          found = { from: others[0].b.name, at: chain[i], ahead: i };
        }
      }
      if (found) {
        forks.set(b.name, found);
        let list = forkPoints.get(found.at);
        if (!list) forkPoints.set(found.at, (list = []));
        list.push(b.name);
      } else {
        forks.set(b.name, { unknown: true });
      }
    }
    return { forks, forkPoints };
  }

  /**
   * Struktur-Ansicht: behält nur Commits mit Branch/Tag, Merges, Verzweigungen,
   * Abzweigpunkte und Root-Commits. Eltern werden auf den nächsten behaltenen
   * Vorfahren umgeschrieben; `hidden` zählt die ausgelassenen Commits dazwischen.
   */
  function simplifyCommits(commits, keep = new Set()) {
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const children = new Map();
    for (const c of commits) for (const p of c.parents) children.set(p, (children.get(p) || 0) + 1);

    const interesting = (c) =>
      c.refs.length > 0 || c.parents.length !== 1 || (children.get(c.hash) || 0) !== 1 || keep.has(c.hash);

    const resolve = (h) => {
      let skipped = 0;
      let cur = byHash.get(h);
      while (cur && !interesting(cur)) {
        skipped++;
        h = cur.parents[0];
        cur = byHash.get(h);
      }
      return { h, skipped };
    };

    const out = [];
    for (const c of commits) {
      if (!interesting(c)) continue;
      const parents = [];
      let hidden = 0;
      c.parents.forEach((p, i) => {
        const r = resolve(p);
        if (i === 0) hidden = r.skipped;
        if (!parents.includes(r.h)) parents.push(r.h);
      });
      out.push({ ...c, parents, hidden });
    }
    return out;
  }

  /**
   * Sortierung nach Inhalt: Leere Commits (c.emptyOf gesetzt, d.h. gleicher Dateistand
   * wie ein Elternteil – typischerweise GitHub-PR-Merges) rücken direkt über ihren
   * jüngsten Elternteil. Sie bringen nichts Neues, also sollen sie Branches mit echtem
   * Mehr-Inhalt nicht nach unten drücken. Kinder bleiben immer über ihren Eltern.
   */
  function sinkEmptyCommits(commits) {
    const list = commits.slice();
    // von unten nach oben: Eltern sind schon an ihrem endgültigen Platz
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      if (!c.emptyOf) continue;
      let target = -1;
      for (let k = i + 1; k < list.length; k++) {
        if (c.parents.includes(list[k].hash)) { target = k; break; }
      }
      if (target <= i + 1) continue; // Eltern nicht geladen oder schon direkt darunter
      list.splice(i, 1);
      list.splice(target - 1, 0, c);
    }
    return list;
  }

  /** Quell-/Ziel-Branch aus einer Merge-Nachricht lesen (GitHub-PR, git merge, freie Form). */
  function parseMergeSubject(s) {
    let m;
    if ((m = /^Merge pull request #(\d+) from [^/\s]+\/(\S+)/.exec(s))) return { from: m[2], pr: m[1] };
    if ((m = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into (\S+))?/.exec(s))) {
      return { from: m[1].replace(/^origin\//, ''), into: m[2] || null };
    }
    if ((m = /^Merge (\S+) (?:in|into) (\S+)/.exec(s))) return { from: m[1], into: m[2] };
    return null;
  }

  /**
   * Ordnet Commits einem Branch zu – auch Branches, die es nicht mehr gibt.
   *
   * 1. Vorhandene Branches beanspruchen ihre First-Parent-Kette: Hauptbranch zuerst,
   *    dann von der ältesten zur jüngsten Spitze (wer auf einem anderen aufbaut, hört
   *    dort auf, wo der ältere beginnt).
   * 2. Gelöschte Branches: Bei Merges, deren zweiter Elternteil noch niemandem gehört,
   *    wird der Name aus der Merge-Nachricht genommen ("Merge pull request #2 from
   *    owner/gdd/vision") und die Kette ab dort zugeordnet.
   *
   * Rückgabe: owner  Map Hash -> { name, deleted, pr, merge }
   *           ghosts Map Hash -> { name, pr, merge }  (letzter Commit eines gelöschten Branches)
   */
  function inferBranches(commits, branches, head) {
    const byHash = new Map(commits.map((c) => [c.hash, c]));
    const row = new Map(commits.map((c, i) => [c.hash, i]));
    const owner = new Map();
    const claim = (tip, info) => {
      let cur = byHash.get(tip);
      while (cur && !owner.has(cur.hash)) {
        owner.set(cur.hash, info);
        cur = byHash.get(cur.parents[0]);
      }
    };

    const cands = branches.filter((b) => row.has(b.hash));
    const hasRootName = cands.some((b) => ROOT_NAMES.has(plainName(b)));
    const isRoot = (b) => (hasRootName ? ROOT_NAMES.has(plainName(b)) : !b.remote && b.name === head);
    cands.sort((a, b) => (isRoot(b) - isRoot(a)) || (row.get(b.hash) - row.get(a.hash)) || (a.remote - b.remote));
    for (const b of cands) claim(b.hash, { name: b.name, deleted: false });

    const ghosts = new Map();
    for (const c of commits) {
      if (c.parents.length < 2) continue;
      const info = parseMergeSubject(c.subject);
      if (!info) continue;
      if (info.into && !owner.has(c.hash)) claim(c.hash, { name: info.into, deleted: true });
      const p2 = c.parents[1];
      if (!byHash.has(p2)) continue;
      const meta = { name: info.from, deleted: true, pr: info.pr || null, merge: c.hash };
      if (owner.has(p2)) {
        // Commits stecken noch in einem anderen Branch: Name trotzdem als gelöscht merken
        if (!ghosts.has(p2) && !owner.get(p2).deleted) ghosts.set(p2, { ...meta, contained: true });
        continue;
      }
      claim(p2, meta);
      ghosts.set(p2, meta);
    }
    return { owner, ghosts };
  }

  const api = { similarity, parseMergeSubject, computeLayout, sinkEmptyCommits, inferBranches, firstParentChain, ancestors, computeForks, simplifyCommits, plainName, PALETTE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GraphLayout = api;
})(typeof window !== 'undefined' ? window : globalThis);
