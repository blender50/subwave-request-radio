import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log.js';

// SUB/WAVE holds a library walk that finds too many files "replaced at the same path" (over 200)
// and waits for the operator to answer: accept (keep the analysis: tags or dates changed, audio
// didn't) or confirm (clear it for re-analysis). The answer applies to every held file, whichever
// signal found it. This reads the latest walk from SUB/WAVE's tagger run logs (admin API),
// recommends one answer from the split, and can send it.
//
// Recommendation: nearly all found by change time (same size) → accept; that's tag syncs such as
// Lidarr's "keep in sync with MusicBrainz". A real number found by size (upgrades, re-rips) →
// confirm: slower, but right for the real replacements.

export function parseWalk(text) {
  const check = /Replaced-file check: .*?;\s*(\d[\d,]*) by size, (\d[\d,]*) by change time/.exec(text);
  if (!check) return null;
  const n = (s) => Number(String(s).replace(/,/g, ''));
  const held = /(\d[\d,]*) tracks look replaced at the same path[^\n]*NOT cleared/.exec(text);
  const cleared = /(\d[\d,]*) file\(s\) replaced at the same path since they were measured: their audio analysis is due again/.exec(text);
  const accepted = /(\d[\d,]*) file\(s\) accepted as changed: their analysis is kept/.exec(text);
  return {
    bySize: n(check[1]),
    byTime: n(check[2]),
    held: held ? n(held[1]) : 0,
    outcome: held ? 'held' : cleared ? `cleared ${n(cleared[1])} for re-analysis` : accepted ? `accepted ${n(accepted[1])}` : 'nothing to act on',
  };
}

export function recommend({ bySize, byTime }) {
  const total = bySize + byTime;
  const tolerance = Math.max(5, Math.round(total * 0.05));
  return bySize <= tolerance
    ? { answer: 'accept', why: `${byTime} of ${total} changed without changing size: tag rewrites (such as a MusicBrainz sync), not new audio. Keep the analysis.` }
    : { answer: 'confirm', why: `${bySize} changed size, which can be a real replacement (an upgrade or re-rip). Re-analysing all ${total} is slower but right for those.` };
}

// "tagger-run-20261211-153400-tag" → its start time. The ids carry no zone; SUB/WAVE writes them in
// its container's time, UTC unless TZ is set there.
function idTime(id) {
  const m = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(id || '');
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

export class LibraryHealth {
  constructor({ sw, dataDir }) {
    this.sw = sw;
    this.file = join(dataDir, 'library-health.json');
    try {
      this.last = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {
      this.last = null;
    }
  }

  async check() {
    const [status, logs] = await Promise.all([this.sw.taggerStatus().catch(() => null), this.sw.taggerLogs().catch(() => null)]);
    const t = status?.tagger || status || {};
    // SUB/WAVE's own record of what is waiting (GET /library/tagger → tagger.holds) is the
    // authority. The run logs only add the size / change-time split: runs started from the command
    // line (docker exec … npm run tag) write no run log, so the newest log can show a hold that has
    // since been answered.
    const holds = Array.isArray(t.holds) ? t.holds : null;
    const replacedHold = holds?.find((h) => /replaced/i.test(typeof h === 'string' ? h : JSON.stringify(h))) || null;
    const holdText = replacedHold && (typeof replacedHold === 'string' ? replacedHold : replacedHold.message || replacedHold.text || JSON.stringify(replacedHold));

    const arr = Array.isArray(logs) ? logs : Object.values(logs || {}).find(Array.isArray) || [];
    const list = arr
      .map((l) => (typeof l === 'string' ? { id: l } : { ...l, id: l.id || l.name || l.file }))
      .filter((l) => l.id)
      .sort((a, b) => String(b.id).localeCompare(String(a.id)));
    let walk = null;
    for (const l of list.slice(0, 8)) {
      const text = await this.sw.taggerLog(l.id).catch(() => '');
      const w = parseWalk(text);
      if (w) {
        walk = { ...w, logId: String(l.id).replace(/\.log$/, ''), at: idTime(l.id) };
        break;
      }
    }

    let hold = null;
    if (replacedHold || (!holds && walk?.outcome === 'held')) {
      // The split comes from the newest held walk in the logs; without one, recommend the safe answer.
      const split = walk?.outcome === 'held' ? walk : null;
      const count = split?.held || Number((/(\d[\d,]*) tracks look replaced/.exec(holdText || '') || [])[1]?.replace(/,/g, '')) || null;
      hold = split
        ? { count, bySize: split.bySize, byTime: split.byTime, logId: split.logId, at: split.at, ...recommend(split) }
        : { count, bySize: null, byTime: null, logId: null, at: null, answer: 'confirm', why: 'SUB/WAVE didn’t log the size / change-time split for this hold, so re-analysing is the safe answer.' };
    }
    const lastWalk = walk && {
      logId: walk.logId,
      at: walk.at,
      bySize: walk.bySize,
      byTime: walk.byTime,
      // A held walk that SUB/WAVE no longer lists was answered outside the run logs.
      outcome: walk.outcome === 'held' && !hold ? 'held, since answered' : walk.outcome,
    };
    const result = { checkedAt: Date.now(), running: Boolean(t.running), statusKnown: Boolean(holds), lastWalk, hold };
    if (hold && hold.logId !== this.last?.hold?.logId) {
      log.warn('SUB/WAVE library hold: replaced files waiting for an answer', { files: hold.count, bySize: hold.bySize, byChangeTime: hold.byTime, recommend: hold.answer });
    }
    this.last = result;
    try {
      writeFileSync(this.file, JSON.stringify(result, null, 2));
    } catch {}
    return result;
  }

  // answer: 'accept' | 'confirm'. SUB/WAVE refuses (409) while a tagger/analyzer run is active.
  async answer(answer) {
    if (answer !== 'accept' && answer !== 'confirm') throw Object.assign(new Error('Answer must be accept or confirm'), { status: 400 });
    try {
      await this.sw.reconcile(answer === 'accept' ? { acceptReplaced: true } : { confirmReplaced: true });
    } catch (e) {
      if (e.status === 409) throw Object.assign(new Error('SUB/WAVE is already running a tagging or analysis job. Try again when it finishes.'), { status: 409 });
      throw e;
    }
    log.info('SUB/WAVE library hold answered', { answer, files: this.last?.hold?.count ?? null });
    return { ok: true, answer };
  }

  async analyze() {
    try {
      await this.sw.analyze();
    } catch (e) {
      if (e.status === 409) throw Object.assign(new Error('SUB/WAVE is already running a tagging or analysis job.'), { status: 409 });
      throw e;
    }
    log.info('SUB/WAVE analysis started');
    return { ok: true };
  }
}
