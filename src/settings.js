import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './log.js';
import { SEASON_PATTERN } from './seasonal.js';

// Settings that can be changed from the web UI while running. Each one is a path into the live
// config object, so a change takes effect at once. Saved overrides live in data/settings.json and
// win over .env on start-up. Secrets (passwords, keys, tokens) are deliberately not here; the one URL
// (the request-parsing model server) refuses embedded credentials.
export const TUNABLES = [
  // The show
  { key: 'show', group: 'Show', label: 'Show name to run inside', type: 'text', help: 'Must match the SUB/WAVE show name exactly (case ignored).' },
  { key: 'announceMode', group: 'Show', label: 'How the DJ reads our lines', type: 'enum', options: ['raw', 'styled'], help: 'Raw is read as written. Styled lets the DJ reword it, which can lose the meaning.' },
  { key: 'operatorName', group: 'Show', label: 'Your name, credited for runs started from this page', type: 'text', optional: true, help: 'Leave empty for no credit. The DJ says it as a studio pick, not a listener request.' },
  { key: 'countryFixes', group: 'Show', label: 'Artist countries to fix by hand', type: 'text', optional: true, maxLength: 2000, help: 'For country requests (“some Canadian music”). Artist=country code, separated by semicolons, e.g. Sarah Harmer=CA; Air=FR. These win over MusicBrainz.' },
  { key: 'shaping.runMaxMinutes', group: 'Show', label: 'End a run after this many minutes without a new request', type: 'int', min: 0, max: 600, help: '0 keeps a run going until the next request. Steering (more, mix it up…) counts as a new request. Then the station’s own picks take over and requests are open.' },
  { key: 'shaping.promptEvery', group: 'Show', label: 'Ask for requests after this many quiet tracks', type: 'int', min: 0, max: 30, help: '0 turns the reminder off.' },

  // Shaping the run
  { key: 'shaping.defaultShare', group: 'Artist radio', label: 'Share of tracks by the requested artist', type: 'number', min: 0.05, max: 1, step: 0.05, help: '0.3 is about one in three.' },
  { key: 'shaping.shareSteps', group: 'Artist radio', label: 'Steps for “more” and “less”', type: 'list', min: 0.05, max: 1, help: 'Comma-separated, e.g. 0.15, 0.3, 0.5, 0.7, 1' },
  { key: 'shaping.similarMinGenre', group: 'Artist radio', label: 'How closely similar artists must match in style', type: 'number', min: 0, max: 1, step: 0.01, help: 'Raise if picks wander off-style; lower if it keeps falling back to the requested artist.' },
  { key: 'shaping.maxSeedOnly', group: 'Artist radio', label: 'Extra tracks by the requested artist when nothing similar is found', type: 'int', min: 0, max: 10, help: 'Then the run hands back to the station. 0 hands back right after the request.' },
  { key: 'shaping.skipFiller', group: 'Artist radio', label: 'Skip intros, skits and interludes', type: 'bool', help: 'Tracks titled “… (intro)”, “… (outro)”, “Skit” or “Interlude” are never picked. A song simply called “Intro” still plays.' },
  { key: 'shaping.arrivalCheckMinutes', group: 'Artist radio', label: 'Check for an ordered artist every … minutes', type: 'int', min: 1, max: 30, help: 'While a run waits for a requested artist Lidarr is fetching, how often to look for them in the library. When they land, they take over the run.' },
  { key: 'shaping.maxFillMinutes', group: 'Artist radio', label: 'Longest track from other artists, in minutes', type: 'int', min: 0, max: 60, help: 'Keeps an 18-minute live mix out of the filler. The requested artist’s own tracks can run longer. 0 = no limit.' },
  { key: 'shaping.artistGap', group: 'Artist radio', label: 'Tracks before a similar artist can repeat', type: 'int', min: 0, max: 10 },
  { key: 'shaping.songTopN', group: 'Song radio', label: 'Sound-alikes to choose from', type: 'int', min: 1, max: 50, help: 'Fewer stays closer to the requested song.' },

  // Playlists
  { key: 'playlists.autoSave', group: 'Playlists', label: 'Save every run as a playlist when it ends', type: 'bool', help: 'Each run’s set list (what aired, in order) becomes a Navidrome playlist, ready to edit in SUB/WAVE’s Playlists. Off: save runs by hand from the Live page.' },
  { key: 'playlists.minTracks', group: 'Playlists', label: 'Shortest run to save automatically', type: 'int', min: 1, max: 50, help: 'In tracks aired.' },
  { key: 'playlists.public', group: 'Playlists', label: 'Make saved playlists public', type: 'bool', help: 'Needed if SUB/WAVE signs in to Navidrome as a different user from the sidecar.' },

  // Christmas
  { key: 'shaping.christmasOffSeason', group: 'Christmas', label: 'Keep Christmas songs out of other runs outside the season', type: 'bool', help: 'Asking for Christmas music (or a Christmas song) still plays it any time.' },
  { key: 'shaping.christmasOnlyWhenAsked', group: 'Christmas', label: 'Christmas songs only when someone asks for them', type: 'bool', help: 'On: never in other runs, even in the season. Asking for Christmas music, or a Christmas song, still plays it.' },
  { key: 'shaping.christmasSeason', group: 'Christmas', label: 'Christmas season', type: 'text', pattern: SEASON_PATTERN, patternHelp: 'must be MM-DD..MM-DD, e.g. 11-15..12-31', help: 'Month-day to month-day. Can wrap the new year, e.g. 12-01..01-06.' },

  // Request parsing
  { key: 'llm.url', group: 'Request parsing', label: 'Model server', type: 'url', optional: true, help: 'An OpenAI-compatible endpoint, including /v1. Ollama: http://<host>:11434/v1. Empty: the plain rules only.' },
  { key: 'llm.model', group: 'Request parsing', label: 'Model', type: 'model', optional: true, modelsFrom: 'llm.url', help: 'The model your DJ already uses keeps Ollama from swapping models.' },
  { key: 'llm.timeoutS', group: 'Request parsing', label: 'Seconds to wait for the model', type: 'int', min: 5, max: 120, help: 'Then the request is treated as unreadable.' },

  // Queue behaviour
  { key: 'timing.queueAhead', group: 'Queue', label: 'Tracks kept queued ahead', type: 'int', min: 1, max: 3, help: '2 matches SUB/WAVE’s pair-drain.' },
  { key: 'timing.promoteRequests', group: 'Queue', label: 'Move requests ahead of our picks', type: 'bool', help: 'Removes our unplayed picks so a request plays next.' },
  { key: 'timing.replacePoorStandIn', group: 'Queue', label: 'Replace a poor stand-in with the closest relative', type: 'bool', help: 'When the booth answers an artist we don’t have with someone unrelated, take its track out and start the run on the closest relative we own instead. Song requests are left alone.' },
  { key: 'timing.clearOnShowEnd', group: 'Queue', label: 'Clear our picks when the show ends', type: 'bool' },
  { key: 'timing.requestMatchTimeoutS', group: 'Queue', label: 'Seconds to wait for the booth on a miss', type: 'int', min: 10, max: 600 },
  { key: 'timing.jitLeadS', group: 'Queue', label: 'Hold the next slot until this many seconds remain', type: 'int', min: 30, max: 600, help: 'Only used when moving requests ahead is off.' },

  // Lidarr
  { key: 'librarian.mode', group: 'Lidarr', label: 'Library gaps', type: 'enum', options: ['off', 'suggest', 'add'], help: 'Suggest only logs missing artists; add puts the closest one in Lidarr with one album.' },
  { key: 'librarian.albumPick', group: 'Lidarr', label: 'Album to add', type: 'enum', options: ['popular', 'newest'] },
  { key: 'librarian.peersPerRequest', group: 'Lidarr', label: 'Artists added per request', type: 'int', min: 0, max: 3 },
  { key: 'librarian.maxPerDay', group: 'Lidarr', label: 'Artists added per 24 hours', type: 'int', min: 0, max: 20 },
  { key: 'librarian.missingAction', group: 'Lidarr', label: 'When a requested artist is missing', type: 'enum', options: ['add', 'suggest'], help: 'Add: the artist, then its closest missing relatives, up to “Artists added per request”. Suggest: put them on the Suggestions list (Tools) instead.' },
  { key: 'librarian.relativesAction', group: 'Lidarr', label: 'Relatives of a requested artist you already have', type: 'enum', options: ['add', 'suggest', 'off'], help: 'Add: its closest missing relatives. Suggest: the Suggestions list, to add by hand. Off: nothing (the gap list still notes them).' },
  { key: 'librarian.addFrom', group: 'Lidarr', label: 'Adds come from', type: 'enum', options: ['everyone', 'operator'], help: 'Everyone: any request can add to Lidarr. Operator: only runs started from this page add; listener requests still log their gaps.' },

  // Report
  { key: 'report.to', group: 'Daily report', label: 'Send to', type: 'text', help: 'Comma-separated addresses.' },
  { key: 'report.time', group: 'Daily report', label: 'Send at (24-hour time)', type: 'time' },
  { key: 'report.hours', group: 'Daily report', label: 'Hours covered', type: 'int', min: 1, max: 168 },
  { key: 'report.skipEmpty', group: 'Daily report', label: 'Skip days with no requests', type: 'bool' },
];

const get = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
const set = (obj, path, v) => {
  const ks = path.split('.');
  const last = ks.pop();
  ks.reduce((o, k) => o[k], obj)[last] = v;
};

export class Settings {
  constructor(cfg, dataDir) {
    this.cfg = cfg;
    this.file = join(dataDir, 'settings.json');
    this.defaults = Object.fromEntries(TUNABLES.map((t) => [t.key, structuredClone(get(cfg, t.key))]));
    this.overrides = {};
    try {
      this.overrides = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch {}
    for (const [k, v] of Object.entries(this.overrides)) {
      const t = TUNABLES.find((x) => x.key === k);
      if (!t) continue;
      try {
        set(cfg, k, coerce(t, v));
      } catch (e) {
        log.warn('ignoring saved setting', { key: k, err: e.message });
      }
    }
  }

  describe() {
    return TUNABLES.map((t) => ({
      ...t,
      value: get(this.cfg, t.key),
      default: this.defaults[t.key],
      overridden: Object.hasOwn(this.overrides, t.key),
    }));
  }

  // Validate everything first; apply only if all are valid.
  update(changes) {
    const next = {};
    for (const [k, v] of Object.entries(changes || {})) {
      const t = TUNABLES.find((x) => x.key === k);
      if (!t) throw Object.assign(new Error(`unknown setting ${k}`), { status: 400 });
      next[k] = v === null ? null : coerce(t, v);
    }
    for (const [k, v] of Object.entries(next)) {
      if (v === null) {
        delete this.overrides[k];
        set(this.cfg, k, structuredClone(this.defaults[k]));
      } else {
        this.overrides[k] = v;
        set(this.cfg, k, v);
      }
    }
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.overrides, null, 2));
    renameSync(tmp, this.file);
    log.info('settings changed', { keys: Object.keys(next) });
    return this.describe();
  }
}

export function coerce(t, v) {
  const bad = (why) => {
    throw Object.assign(new Error(`${t.label}: ${why}`), { status: 400 });
  };
  switch (t.type) {
    case 'bool':
      if (typeof v === 'boolean') return v;
      if (v === 'true' || v === 'false') return v === 'true';
      return bad('must be on or off');
    case 'int':
    case 'number': {
      const n = Number(v);
      if (!Number.isFinite(n)) bad('must be a number');
      if (t.type === 'int' && !Number.isInteger(n)) bad('must be a whole number');
      if (t.min != null && n < t.min) bad(`must be at least ${t.min}`);
      if (t.max != null && n > t.max) bad(`must be at most ${t.max}`);
      return n;
    }
    case 'list': {
      const arr = (Array.isArray(v) ? v : String(v).split(',')).map((x) => Number(String(x).trim()));
      if (!arr.length || arr.some((n) => !Number.isFinite(n))) bad('must be numbers separated by commas');
      if (arr.some((n) => n < t.min || n > t.max)) bad(`each must be between ${t.min} and ${t.max}`);
      return [...new Set(arr)].sort((a, b) => a - b);
    }
    case 'enum':
      if (!t.options.includes(v)) bad(`must be one of ${t.options.join(', ')}`);
      return v;
    case 'time':
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v))) bad('must be HH:MM, e.g. 07:30');
      return String(v);
    case 'url': {
      const s = String(v).trim().replace(/\/+$/, '');
      if (!s) return t.optional ? '' : bad('can’t be empty');
      let u;
      try {
        u = new URL(s);
      } catch {
        return bad('must be a URL, e.g. http://192.168.1.10:11434/v1');
      }
      if (!/^https?:$/.test(u.protocol)) bad('must start with http:// or https://');
      if (u.username || u.password) bad('can’t contain a user name or password');
      return s;
    }
    case 'model': {
      const s = String(v).trim();
      if (!s && !t.optional) bad('can’t be empty');
      if (s.length > 200 || /\s/.test(s)) bad('must be a model name, e.g. qwen3.5:9b');
      return s;
    }
    case 'text': {
      const s = String(v).trim();
      if (!s && !t.optional) bad('can’t be empty');
      if (s.length > (t.maxLength || 200)) bad('is too long');
      if (t.pattern && !t.pattern.test(s)) bad(t.patternHelp || 'has the wrong format');
      return s;
    }
    default:
      return bad('unsupported type');
  }
}
