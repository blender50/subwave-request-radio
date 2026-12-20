import { fetchJson } from './http.js';
import { norm } from './navidrome.js';
import { isChristmas } from './seasonal.js';

// Minimal Lidarr v1 client: look up and add an artist (unmonitored, no search), then monitor and
// search exactly one album, so a whole back catalogue is never grabbed.
export class Lidarr {
  constructor(cfg) {
    this.cfg = cfg;
  }

  get configured() {
    return Boolean(this.cfg.url && this.cfg.key);
  }

  api(method, path, body) {
    return fetchJson(`${this.cfg.url}/api/v1${path}`, { method, body, headers: { 'X-Api-Key': this.cfg.key }, timeoutS: 30 });
  }

  // Names (normalised) and MusicBrainz ids of every artist Lidarr already tracks, with or without files.
  async known() {
    const list = await this.api('GET', '/artist');
    return {
      names: new Set(list.map((a) => norm(a.artistName))),
      ids: new Set(list.map((a) => a.foreignArtistId)),
    };
  }

  // The years of an artist's studio albums across their whole discography as Lidarr knows it
  // (monitored or not; compilations, live albums and other secondary types left out). Null if
  // Lidarr doesn't track them. For "is this artist the seed's contemporary?".
  async careerYears(name) {
    if (!this.configured) return null;
    const now = Date.now();
    if (!this._index || now - this._index.at > 3600e3) {
      const list = await this.api('GET', '/artist');
      this._index = { at: now, ids: new Map(list.map((a) => [norm(a.artistName), a.id])) };
    }
    const id = this._index.ids.get(norm(name));
    if (!id) return null;
    this._careers ||= new Map();
    const hit = this._careers.get(id);
    if (hit && now - hit.at < 24 * 3600e3) return hit.years;
    const albums = await this.api('GET', `/album?artistId=${id}`);
    const years = (albums || [])
      .filter((a) => String(a.albumType).toLowerCase() === 'album' && !(a.secondaryTypes || []).length)
      .map((a) => new Date(a.releaseDate).getUTCFullYear())
      .filter((y) => y > 1900 && y <= new Date().getUTCFullYear());
    this._careers.set(id, { at: now, years });
    return years;
  }

  // Exact (normalised) name match only: adding the wrong artist is worse than adding none.
  async lookup(name) {
    const list = await this.api('GET', `/artist/lookup?term=${encodeURIComponent(name)}`);
    return list.find((a) => norm(a.artistName) === norm(name)) || null;
  }

  async defaults() {
    if (this._defaults) return this._defaults;
    const [roots, qps, mps, tags] = await Promise.all([
      this.api('GET', '/rootfolder'),
      this.api('GET', '/qualityprofile'),
      this.api('GET', '/metadataprofile'),
      this.api('GET', '/tag'),
    ]);
    const byName = (list, name, key = 'name') => (name ? list.find((x) => norm(x[key]) === norm(name)) : null) || list[0];
    const root = byName(roots, this.cfg.rootFolder, 'path');
    const qp = byName(qps, this.cfg.qualityProfile);
    const mp = byName(mps, this.cfg.metadataProfile);
    if (!root || !qp || !mp) throw new Error('Lidarr has no root folder / quality profile / metadata profile');
    let tag = tags.find((t) => norm(t.label) === norm(this.cfg.tag));
    if (!tag && this.cfg.tag) tag = await this.api('POST', '/tag', { label: this.cfg.tag });
    this._defaults = { rootFolderPath: root.path, qualityProfileId: qp.id, metadataProfileId: mp.id, tags: tag ? [tag.id] : [] };
    return this._defaults;
  }

  // latest = Lidarr's own "Monitor: Latest Album" + search, in one step: Lidarr monitors and searches
  // just its newest album itself, so nothing is left for its post-add refresh to undo. Otherwise the
  // artist goes in with nothing monitored, and we pick, monitor and search one album ourselves.
  async addArtist(found, { latest = false } = {}) {
    const d = await this.defaults();
    return this.api('POST', '/artist', {
      ...found,
      ...d,
      monitored: true,
      monitorNewItems: 'none',
      addOptions: latest ? { monitor: 'latest', searchForMissingAlbums: true } : { monitor: 'none', searchForMissingAlbums: false },
    });
  }

  // A freshly added artist's albums appear once Lidarr's metadata refresh finishes.
  async waitForAlbums(artistId, { tries = 12, everyMs = 15000 } = {}) {
    for (let i = 0; i < tries; i++) {
      const albums = await this.api('GET', `/album?artistId=${artistId}`);
      if (albums.length) return albums;
      await new Promise((r) => setTimeout(r, everyMs));
    }
    return [];
  }

  // Lidarr adds the artist unmonitored when addOptions.monitor is 'none', and an unmonitored artist's
  // albums are never downloaded — so monitor the artist (new albums stay off) along with the one album.
  async monitorAndSearch(albumId, artistId) {
    if (artistId) {
      const a = await this.api('GET', `/artist/${artistId}`);
      if (!a.monitored) await this.api('PUT', `/artist/${artistId}`, { ...a, monitored: true, monitorNewItems: 'none' });
    }
    await this.api('PUT', '/album/monitor', { albumIds: [albumId], monitored: true });
    return this.api('POST', '/command', { name: 'AlbumSearch', albumIds: [albumId] });
  }

  // Lidarr's own refresh of a just-added artist can save over our "monitored" flag, and an
  // unmonitored artist downloads nothing. Re-check later; if it was undone, monitor the artist and
  // album again and re-run the search (unless the album already has files).
  async ensureMonitored(artistId, albumTitle) {
    const a = await this.api('GET', `/artist/${artistId}`);
    if (a.monitored) return { changed: false };
    await this.api('PUT', `/artist/${artistId}`, { ...a, monitored: true, monitorNewItems: 'none' });
    const albums = albumTitle ? await this.api('GET', `/album?artistId=${artistId}`) : [];
    const album = albums.find((x) => norm(x.title) === norm(albumTitle));
    if (!album) return { changed: true, searched: false, reason: 'album not found' };
    await this.api('PUT', '/album/monitor', { albumIds: [album.id], monitored: true });
    if ((album.statistics?.trackFileCount || 0) > 0) return { changed: true, searched: false, reason: 'has files' };
    await this.api('POST', '/command', { name: 'AlbumSearch', albumIds: [album.id] });
    return { changed: true, searched: true };
  }
}

// Studio albums only, released already. "popular": the album holding most of the artist's top
// tracks (from Deezer), then Lidarr's rating votes; "newest": latest release date.
export function chooseAlbum(albums, { pick = 'popular', popularTitles = [] } = {}) {
  const now = Date.now();
  const released = (a) => !a.releaseDate || Date.parse(a.releaseDate) <= now;
  let studio = albums.filter((a) => a.albumType === 'Album' && !(a.secondaryTypes || []).length && released(a));
  // Some artists (early blues, say) have no studio album in Lidarr's metadata, only compilations:
  // then the compilations are the choice, by the same rules.
  if (!studio.length) studio = albums.filter((a) => a.albumType === 'Album' && (a.secondaryTypes || []).every((t) => /compilation/i.test(t?.name || t)) && released(a));
  if (!studio.length) return null;
  // A Christmas album is never the one to fetch for an artist (unless it's all there is): a run only
  // plays Christmas songs when someone asks for them.
  const yearRound = studio.filter((a) => !isChristmas({ title: a.title, album: a.title }));
  if (yearRound.length) studio = yearRound;
  const newest = [...studio].sort((a, b) => Date.parse(b.releaseDate || 0) - Date.parse(a.releaseDate || 0))[0];
  if (pick === 'newest') return newest;

  const counts = new Map();
  for (const t of popularTitles) counts.set(norm(t), (counts.get(norm(t)) || 0) + 1);
  const byTop = studio
    .map((a) => ({ a, n: counts.get(norm(a.title)) || 0 }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n)[0];
  if (byTop) return byTop.a;
  const byVotes = [...studio].sort((a, b) => (b.ratings?.votes || 0) - (a.ratings?.votes || 0))[0];
  return byVotes?.ratings?.votes ? byVotes : newest;
}
