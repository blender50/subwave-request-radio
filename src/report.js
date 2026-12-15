import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

// Daily digest: requests and their outcomes, Lidarr adds (requested vs related), misses and errors,
// and the most-missed related artists. Built from data/events.jsonl, lidarr.json and library-gaps.jsonl.
export function buildReport(dataDir, { hours = 24, now = Date.now(), tz = process.env.TZ || 'UTC', maxPerDay = 3 } = {}) {
  const since = now - hours * 3600e3;
  const events = readJsonl(join(dataDir, 'events.jsonl')).filter((e) => Date.parse(e.t) >= since);
  const gaps = readJsonl(join(dataDir, 'library-gaps.jsonl')).filter((e) => Date.parse(e.t) >= since);
  let lidarr = { attempted: {}, adds: [] };
  try {
    lidarr = JSON.parse(readFileSync(join(dataDir, 'lidarr.json'), 'utf8'));
  } catch {}

  const time = (t) => new Date(t).toLocaleTimeString('en-CA', { timeZone: tz, hour: 'numeric', minute: '2-digit' });

  // Requests, each joined to how it eventually resolved.
  const requests = [];
  for (const e of events.filter((x) => x.kind === 'request')) {
    const later = events.find(
      (x) => (x.kind === 'request.stand-in' || x.kind === 'request.fallback') && x.text === e.text && Date.parse(x.t) >= Date.parse(e.t) && Date.parse(x.t) - Date.parse(e.t) < 15 * 60e3,
    );
    let outcome, miss = false;
    if (e.outcome === 'hit') outcome = e.seed?.mode === 'song' ? `song radio: "${e.seed.title}" by ${e.seed.artist}` : e.seed?.mode === 'country' ? `${e.seed.countryName}${e.seed.style ? ` ${e.seed.style}` : ''} radio` : e.seed?.mode === 'genre' ? `${e.seed.genre} radio` : `${e.seed?.artist} radio`;
    else if (e.outcome === 'steer') outcome = `steering (${e.intent?.adjust})`;
    else if (e.outcome === 'booth') outcome = 'left to the booth (mood/genre request)';
    else if (later?.kind === 'request.stand-in') ((outcome = `not in library; booth played ${later.standIn?.artist} instead`), (miss = true));
    else if (later?.kind === 'request.fallback') ((outcome = later.alt ? `not in library; rolled with ${later.alt.artist}` : 'not found; nothing close in the library'), (miss = true));
    else ((outcome = 'not in library (no resolution logged)'), (miss = true));
    requests.push({ t: e.t, who: e.origin === 'ui' ? `${e.who || 'studio'} (web UI)` : e.who || 'anon', text: e.text, outcome, miss });
  }

  const attempts = Object.values(lidarr.attempted || {}).filter((a) => a.at >= since);
  const added = attempts.filter((a) => a.result === 'added');
  const addedRequested = added.filter((a) => a.requested);
  const addedRelated = added.filter((a) => !a.requested);
  const lidarrProblems = attempts.filter((a) => a.result !== 'added' && a.result !== 'pending');

  // A SUB/WAVE library hold waiting for an answer (written by library-health.js).
  let hold = null;
  try {
    hold = JSON.parse(readFileSync(join(dataDir, 'library-health.json'), 'utf8')).hold || null;
  } catch {}
  const holdText = hold
    ? `${hold.count ?? 'Some'} files look replaced since SUB/WAVE measured them${hold.bySize == null ? '' : ` (${hold.bySize} by size, ${hold.byTime} by change time)`}. Recommended: ${hold.answer === 'accept' ? 'keep the analysis (accept)' : 're-analyse (confirm)'}. ${hold.why} Answer it in the Request Radio web UI, Tools → SUB/WAVE library.`
    : null;

  const gapCount = new Map();
  for (const g of gaps) for (const name of g.missing || []) gapCount.set(name, (gapCount.get(name) || 0) + 1);
  const topGaps = [...gapCount].sort((a, b) => b[1] - a[1]).slice(0, 15);

  const misses = requests.filter((r) => r.miss);
  const queued = events.filter((e) => e.kind === 'queued').length;
  // Suggestions to review: new or seen again in this report's period, most-suggested first.
  const known = new Set(Object.keys(lidarr.attempted || {}));
  const suggestions = Object.entries(lidarr.suggestions || {})
    .filter(([k, s]) => s.lastAt >= since && !known.has(k) && !lidarr.dismissed?.[k])
    .map(([, s]) => s)
    .sort((a, b) => b.count - a.count || b.lastAt - a.lastAt)
    .slice(0, 15);
  const sugText = (s) => `${s.name}${s.count > 1 ? ` (${s.count}×)` : ''}: ${s.requested ? 'requested' : `near ${(s.reasons || []).map((r) => r.for).join(', ')}`}`;
  const empty = !requests.length && !attempts.length && !hold && !suggestions.length;
  const subject = `${hold ? 'Action needed · ' : ''}Request Radio: ${requests.length} request${requests.length === 1 ? '' : 's'}, ${added.length} added to Lidarr${misses.length + lidarrProblems.length ? `, ${misses.length + lidarrProblems.length} issue(s)` : ''}`;

  const problemText = (a) => ({ 'not-found': 'no exact match in Lidarr', 'added-no-album': 'added, but no studio album to monitor', error: `error: ${a.err}` })[a.result] || a.result;
  const addLine = (a) => `${time(a.at)}  ${a.name || '?'}: "${a.album}"${a.for && !a.requested ? ` (for ${a.for})` : ''}`;
  // The Lidarr limit is a rolling 24 h window over counted adds (lidarr.json "adds").
  // The daily cap counts automatic adds only; adds from the Suggestions list are listed with the rest.
  const windowAdds = (lidarr.adds || []).filter((a) => a.at > now - 24 * 3600e3 && !a.manual && !a.cleared).sort((a, b) => a.at - b.at);
  const when = (t) => {
    const d = new Date(t);
    const sameDay = d.toLocaleDateString('en-CA', { timeZone: tz }) === new Date(now).toLocaleDateString('en-CA', { timeZone: tz });
    return (sameDay ? '' : d.toLocaleDateString('en-CA', { timeZone: tz, weekday: 'short' }) + ' ') + time(t);
  };
  const quotaSummary =
    `${windowAdds.length} of ${maxPerDay} used in the last 24 h` +
    (windowAdds.length >= maxPerDay ? `; next slot frees ${when(windowAdds[0].at + 24 * 3600e3)}` : `; ${maxPerDay - windowAdds.length} available now`);

  // Plain text
  const T = [];
  T.push(`Request Radio, last ${hours} h`, '');
  if (holdText) T.push('SUB/WAVE LIBRARY: WAITING FOR YOU', `  ${holdText}`, '');
  T.push(`REQUESTS (${requests.length})`);
  for (const r of requests) T.push(`  ${time(r.t)}  ${r.who}: "${r.text}" → ${r.outcome}`);
  if (!requests.length) T.push('  none');
  T.push('', `ADDED TO LIDARR: REQUESTED ARTISTS (${addedRequested.length})`);
  for (const a of addedRequested) T.push(`  ${addLine(a)}`);
  if (!addedRequested.length) T.push('  none');
  T.push('', `ADDED TO LIDARR: RELATED ARTISTS (${addedRelated.length})`);
  for (const a of addedRelated) T.push(`  ${addLine(a)}`);
  if (!addedRelated.length) T.push('  none');
  T.push('', `NOT FOUND / ERRORS (${misses.length + lidarrProblems.length})`);
  for (const r of misses) T.push(`  request  ${time(r.t)}  "${r.text}" → ${r.outcome}`);
  for (const a of lidarrProblems) T.push(`  lidarr   ${a.name || '?'} → ${problemText(a)}`);
  if (!misses.length && !lidarrProblems.length) T.push('  none');
  T.push('', `LIDARR DAILY LIMIT (${quotaSummary})`);
  for (const a of windowAdds) T.push(`  added ${when(a.at)}  ${a.artist}${a.album ? `: "${a.album}"` : ''}  → slot frees ${when(a.at + 24 * 3600e3)}`);
  if (!windowAdds.length) T.push('  none in use');
  if (suggestions.length) {
    T.push('', 'SUGGESTED FOR LIDARR (review on the web UI\'s Tools page)');
    for (const s of suggestions) T.push(`  ${sugText(s)}`);
  }
  if (topGaps.length) {
    T.push('', 'MOST-MISSED RELATED ARTISTS');
    T.push('  ' + topGaps.map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', '));
  }
  T.push('', `${queued} tracks queued by the sidecar.`);
  const text = T.join('\n');

  // HTML
  const h = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const table = (head, rows) =>
    rows.length
      ? `<table cellpadding="6" style="border-collapse:collapse;font-size:14px">${'<tr>' + head.map((x) => `<th align="left" style="border-bottom:1px solid #ccc">${h(x)}</th>`).join('') + '</tr>'}${rows
          .map((r) => '<tr>' + r.map((c) => `<td style="border-bottom:1px solid #eee;vertical-align:top">${h(c)}</td>`).join('') + '</tr>')
          .join('')}</table>`
      : '<p style="color:#888">None.</p>';
  const H = [];
  H.push(`<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:760px">`);
  H.push(`<h2 style="margin-bottom:4px">Request Radio</h2><p style="color:#666;margin-top:0">Last ${hours} hours</p>`);
  if (holdText) H.push(`<div style="border-left:4px solid #E2363C;padding:8px 12px;background:#fbeeee"><b>SUB/WAVE library: waiting for you.</b> ${h(holdText)}</div>`);
  H.push(`<h3>Requests (${requests.length})</h3>`, table(['Time', 'Who', 'Asked for', 'Outcome'], requests.map((r) => [time(r.t), r.who, r.text, r.outcome])));
  H.push(`<h3>Added to Lidarr: requested artists (${addedRequested.length})</h3>`, table(['Added', 'Artist', 'Album'], addedRequested.map((a) => [time(a.at), a.name, a.album])));
  H.push(`<h3>Added to Lidarr: related artists (${addedRelated.length})</h3>`, table(['Added', 'Artist', 'Album', 'Related to'], addedRelated.map((a) => [time(a.at), a.name, a.album, a.for])));
  H.push(
    `<h3>Not found / errors (${misses.length + lidarrProblems.length})</h3>`,
    table(['Where', 'What', 'Result'], [...misses.map((r) => ['request', `${time(r.t)} "${r.text}"`, r.outcome]), ...lidarrProblems.map((a) => ['Lidarr', a.name, problemText(a)])]),
  );
  H.push(`<h3>Lidarr daily limit</h3><p>${h(quotaSummary)}</p>`, table(['Added', 'Artist', 'Album', 'Slot frees'], windowAdds.map((a) => [when(a.at), a.artist, a.album || '—', when(a.at + 24 * 3600e3)])));
  if (suggestions.length) H.push(`<h3>Suggested for Lidarr (${suggestions.length})</h3><p style="color:#666">Add or dismiss them on the web UI’s Tools page.</p>`, table(['Artist', 'Times', 'Why'], suggestions.map((s) => [s.name, String(s.count), s.requested ? 'requested' : `near ${(s.reasons || []).map((r) => r.for).join(', ')}`])));
  if (topGaps.length) H.push('<h3>Most-missed related artists</h3>', `<p>${topGaps.map(([n, c]) => h(c > 1 ? `${n} (${c})` : n)).join(', ')}</p>`);
  H.push(`<p style="color:#888;font-size:12px">${queued} tracks queued by the sidecar.</p></div>`);

  return { subject, text, html: H.join('\n'), empty };
}

function readJsonl(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}
