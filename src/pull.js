'use strict';

/** Ausgecheckte Branches: Ref -> Arbeitsverzeichnis (auch zusätzliche Worktrees). */
async function checkedOutRefs(git, repo) {
  const map = new Map();
  let dir = null;
  for (const raw of (await git(repo, ['worktree', 'list', '--porcelain'])).split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('worktree ')) dir = line.slice('worktree '.length);
    else if (line.startsWith('branch ')) map.set(line.slice('branch '.length), dir);
  }
  return map;
}

/**
 * Holt alle Remotes und zieht jeden lokalen Branch mit Upstream per Fast-Forward nach.
 * Lokale Commits und uncommittete Änderungen werden nie überschrieben: Was nicht per
 * Fast-Forward geht, bleibt unverändert und wird gemeldet.
 * Bewusst nur Optionen, die auch ältere Git-Versionen (2.21) kennen.
 * @param {(cwd: string, args: string[], opts?: object) => Promise<string>} git
 */
async function pullAll(git, repo) {
  const opts = { timeout: 180000 };
  await git(repo, ['fetch', '--all', '--prune'], opts);

  const worktrees = await checkedOutRefs(git, repo);
  const out = await git(repo, ['for-each-ref', '--format=%(refname)%09%(objectname)%09%(upstream)', 'refs/heads']);
  const result = { updated: [], diverged: [], failed: [] };
  for (const line of out.split('\n').filter(Boolean)) {
    const [ref, hash, upstream] = line.replace(/\r$/, '').split('\t');
    if (!upstream) continue;
    const name = ref.slice('refs/heads/'.length);
    const target = (await git(repo, ['rev-parse', '--verify', '--quiet', `${upstream}^{commit}`]).catch(() => '')).trim();
    if (!target || target === hash) continue; // Upstream gelöscht oder schon aktuell
    try {
      const counts = await git(repo, ['rev-list', '--left-right', '--count', `${hash}...${target}`]);
      const [ahead, behind] = counts.trim().split(/\s+/).map(Number);
      if (!behind) continue; // nur lokale, noch nicht gepushte Commits
      if (ahead) {
        result.diverged.push({ name, ahead, behind });
        continue;
      }
      if (worktrees.has(ref)) {
        // Ausgecheckt: auch die Dateien im Arbeitsverzeichnis aktualisieren
        await git(worktrees.get(ref), ['-c', 'merge.autoStash=false', 'merge', '--ff-only', upstream], opts);
      } else {
        // fetch aus dem eigenen Repo verschiebt den Branch nur per Fast-Forward
        await git(repo, ['fetch', '--no-tags', '--no-prune', '.', `${upstream}:${ref}`], opts);
      }
      result.updated.push({ name, count: behind });
    } catch (err) {
      result.failed.push({ name, error: err.message });
    }
  }
  return result;
}

module.exports = { pullAll };
