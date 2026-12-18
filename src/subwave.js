import { fetchJson } from './http.js';
import { log } from './log.js';

export class Subwave {
  constructor(cfg, { dryRun = false } = {}) {
    this.base = cfg.url;
    this.admin = 'Basic ' + Buffer.from(`${cfg.adminUser}:${cfg.adminPass}`).toString('base64');
    this.station = cfg.stationPass ? { 'x-station-auth': cfg.stationPass } : {};
    this.dryRun = dryRun;
  }

  nowPlaying() {
    return fetchJson(`${this.base}/now-playing`, { headers: this.station });
  }

  state() {
    return fetchJson(`${this.base}/state`, { headers: this.station });
  }

  similarTracks(id, limit = 20) {
    const u = new URL(`${this.base}/similar-tracks`);
    u.searchParams.set('id', id);
    u.searchParams.set('limit', String(limit));
    return fetchJson(u, { headers: this.station });
  }

  // Library maintenance (admin, routes/library/maintenance.ts): the tagger's status, its run logs,
  // and the reconcile / analysis runs the Library page starts.
  taggerStatus() {
    return fetchJson(`${this.base}/library/tagger`, { headers: { authorization: this.admin } });
  }

  taggerLogs() {
    return fetchJson(`${this.base}/library/tagger/logs`, { headers: { authorization: this.admin } });
  }

  async taggerLog(id) {
    const res = await fetch(`${this.base}/library/tagger/logs/${encodeURIComponent(String(id).replace(/\.log$/, ''))}`, {
      headers: { authorization: this.admin },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw Object.assign(new Error(`tagger log ${id} → ${res.status}`), { status: res.status });
    return res.text();
  }

  reconcile(body) {
    return fetchJson(`${this.base}/library/reconcile`, { method: 'POST', headers: { authorization: this.admin }, body });
  }

  analyze() {
    return fetchJson(`${this.base}/library/analyze`, { method: 'POST', headers: { authorization: this.admin }, body: {} });
  }

  search(q) {
    const u = new URL(`${this.base}/dj/search`);
    u.searchParams.set('q', q);
    return fetchJson(u, { headers: { authorization: this.admin } });
  }

  async queueTrack(t) {
    // Same shape as SUB/WAVE's admin row (routes/dj.ts toAdminRow): duration/path/replayGain let it
    // show progress, use the local file and apply loudness without re-fetching. Absent keys are omitted.
    const body = { id: t.id, title: t.title, artist: t.artist, album: t.album };
    for (const k of ['year', 'genre', 'duration', 'path', 'size', 'replayGain']) if (t[k] != null) body[k] = t[k];
    if (this.dryRun) {
      log.info('DRY_RUN queue-track', body);
      return { ok: true, dryRun: true };
    }
    return fetchJson(`${this.base}/dj/queue-track`, {
      method: 'POST',
      headers: { authorization: this.admin },
      body,
    });
  }

  // Remove a not-yet-aired track (DELETE /dj/queue/:trackId). With `qid` (the row's id from /state)
  // and `expectRev` (/state's queueRev) it's a checked edit of exactly that row: SUB/WAVE answers
  // 409 'queue-changed' with the order now if the queue moved first. Without them it removes the
  // FIRST row with that track id, which could be a listener's request for the same track.
  // 409 { reason: 'already-playing' } once Liquidsoap has taken it; 'not-queued' if absent.
  async removeQueued(id, { qid = null, expectRev = null } = {}) {
    if (this.dryRun) {
      log.info('DRY_RUN remove-queued', { id, qid });
      return { removed: true, dryRun: true };
    }
    const u = new URL(`${this.base}/dj/queue/${encodeURIComponent(id)}`);
    if (qid) u.searchParams.set('qid', qid);
    if (expectRev) u.searchParams.set('expectRev', expectRev);
    try {
      const r = await fetchJson(u, { method: 'DELETE', headers: { authorization: this.admin } });
      return { removed: true, queueRev: r?.queueRev ?? null, upcoming: r?.upcoming ?? null };
    } catch (e) {
      if (e.status === 409) return { removed: false, reason: e.body?.reason || 'conflict', queueRev: e.body?.queueRev ?? null, upcoming: e.body?.upcoming ?? null };
      throw e;
    }
  }

  // Move a queued row (SUB/WAVE 1.36+, POST /dj/queue/move): to 'next' | 'up' | 'down' | index.
  // { ok, moved, landedAfterCommitted, queueRev, upcoming }; refusals come back as { ok: false, reason }
  // (409 'queue-changed' with the order now). { unsupported: true } on an older SUB/WAVE.
  async moveQueued(qid, to, expectRev) {
    if (this.dryRun) {
      log.info('DRY_RUN queue-move', { qid, to });
      return { ok: true, moved: true, dryRun: true };
    }
    try {
      const r = await fetchJson(`${this.base}/dj/queue/move`, { method: 'POST', headers: { authorization: this.admin }, body: { qid, to, expectRev } });
      return { ok: true, moved: Boolean(r?.moved), landedAfterCommitted: Boolean(r?.landedAfterCommitted), queueRev: r?.queueRev ?? null, upcoming: r?.upcoming ?? null };
    } catch (e) {
      // A route SUB/WAVE doesn't have answers 404/405 with no reason; a refusal always names one.
      if ((e.status === 404 || e.status === 405) && !e.body?.reason) return { ok: false, unsupported: true };
      if (e.status >= 400 && e.status < 500) return { ok: false, reason: e.body?.reason || `http ${e.status}`, queueRev: e.body?.queueRev ?? null, upcoming: e.body?.upcoming ?? null };
      throw e;
    }
  }

  // Shows, the weekly grid and any takeover (public). `override` is { showId, startedAt, expiresAt }
  // or null.
  // The booth's own record of recent requests and how each ended (matched, substituted, no-match…).
  // Admin-only; what SUB/WAVE's Dash Requests card shows.
  async recentRequests() {
    const r = await fetchJson(`${this.base}/requests`, { headers: { authorization: this.admin } });
    return Array.isArray(r?.requests) ? r.requests : [];
  }

  schedule() {
    return fetchJson(`${this.base}/schedule`, { headers: this.station });
  }

  // A takeover pins a show now (SUB/WAVE's Schedule page does the same): until the schedule next
  // changes, or for 15–720 minutes. Re-posting replaces a running one. The switch lands on air at
  // the next track boundary.
  async takeover(showId, { until = 'schedule-change', minutes } = {}) {
    if (this.dryRun) {
      log.info('DRY_RUN takeover', { showId, until, minutes });
      return { override: { showId, startedAt: Date.now(), expiresAt: Date.now() + (minutes || 60) * 60e3 }, dryRun: true };
    }
    const body = until === 'schedule-change' ? { showId, until } : { showId, until: 'fixed', minutes };
    return fetchJson(`${this.base}/schedule/override`, { method: 'POST', headers: { authorization: this.admin }, body });
  }

  async endTakeover() {
    if (this.dryRun) {
      log.info('DRY_RUN end takeover');
      return { override: null, dryRun: true };
    }
    return fetchJson(`${this.base}/schedule/override`, { method: 'DELETE', headers: { authorization: this.admin } });
  }

  // "styled" lets the on-air persona phrase it in their own voice.
  async say(text, mode = 'styled') {
    if (this.dryRun) {
      log.info('DRY_RUN say', { text, mode });
      return { ok: true, dryRun: true };
    }
    return fetchJson(`${this.base}/dj/say`, {
      method: 'POST',
      headers: { authorization: this.admin },
      body: { text, mode, kind: 'dj-speak' },
      timeoutS: 90, // styling goes through the LLM
    });
  }
}

// activeShow shape isn't documented beyond null; accept a string or an object with id/name.
export function showMatches(activeShow, match) {
  if (!activeShow) return false;
  const m = match.trim().toLowerCase();
  if (typeof activeShow === 'string') return activeShow.toLowerCase() === m;
  return [activeShow.id, activeShow.name, activeShow.slug]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase() === m);
}
