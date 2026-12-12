const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold = LEVELS.info;

// Recent entries (info and above) and live subscribers, for the web UI's activity feed.
const RECENT_MAX = 300;
const recent = [];
const subscribers = new Set();

export function setLevel(l) {
  threshold = LEVELS[l] ?? LEVELS.info;
}

function emit(level, msg, data) {
  if (LEVELS[level] < threshold) return;
  const line = { t: new Date().toISOString(), level, msg, ...(data || {}) };
  (level === 'error' || level === 'warn' ? console.error : console.log)(JSON.stringify(line));
  if (LEVELS[level] >= LEVELS.info) {
    recent.push(line);
    if (recent.length > RECENT_MAX) recent.shift();
    for (const fn of subscribers) {
      try {
        fn(line);
      } catch {}
    }
  }
}

export const log = {
  debug: (m, d) => emit('debug', m, d),
  info: (m, d) => emit('info', m, d),
  warn: (m, d) => emit('warn', m, d),
  error: (m, d) => emit('error', m, d),
};

export const recentLog = () => [...recent];

export function subscribe(fn) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}
