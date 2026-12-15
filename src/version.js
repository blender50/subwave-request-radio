import { readFileSync } from 'node:fs';
import { fetchJson } from './http.js';
import { log } from './log.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
export const VERSION = pkg.version;
export const REPO = 'blender50/subwave-request-radio';
export const releaseUrl = (v) => `https://github.com/${REPO}/releases/tag/v${v}`;

// a > b for plain X.Y.Z versions (a leading "v" is ignored).
export function newer(a, b) {
  const p = (v) => String(v || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}

// Once a day, ask GitHub for the latest release (one unauthenticated GET, nothing sent but the
// request itself). UPDATE_CHECK=false turns it off. Failures are quiet: no network, no hint.
export class UpdateCheck {
  constructor({ enabled = true, fetchLatest } = {}) {
    this.enabled = enabled;
    this.latest = null; // { version, url, checkedAt }
    this.fetchLatest = fetchLatest || (async () => {
      const j = await fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`, { timeoutS: 10, headers: { accept: 'application/vnd.github+json', 'user-agent': `subwave-request-radio/${VERSION}` } });
      return { version: String(j.tag_name || '').replace(/^v/, ''), url: j.html_url || null };
    });
  }

  async check() {
    if (!this.enabled) return null;
    try {
      const l = await this.fetchLatest();
      if (!l?.version) return null;
      this.latest = { ...l, checkedAt: Date.now() };
      if (newer(l.version, VERSION)) log.info('update available', { running: VERSION, latest: l.version });
    } catch (e) {
      log.debug('update check failed', { err: e.message });
    }
    return this.latest;
  }

  start() {
    if (!this.enabled) return;
    setTimeout(() => this.check(), 60e3).unref?.();
    setInterval(() => this.check(), 24 * 3600e3).unref?.();
  }

  status() {
    const l = this.latest;
    return {
      version: VERSION,
      url: releaseUrl(VERSION),
      updateCheck: this.enabled,
      latest: l?.version || null,
      latestUrl: l?.url || null,
      updateAvailable: Boolean(l && newer(l.version, VERSION)),
    };
  }
}
