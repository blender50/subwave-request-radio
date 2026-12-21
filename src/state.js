import { mkdirSync, readFileSync, writeFileSync, renameSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

// Station state, persisted so a restart mid-show picks up where it left off.
export function freshState() {
  return {
    showActive: false,
    dryRun: undefined, // the DRY_RUN this state was built under
    seed: null, // { mode: 'artist'|'song', artist, artistId?, trackId?, title?, via, requestedBy }
    share: null, // artist mode: fraction of tracks by the seed artist
    topN: null, // song mode: how many nearest neighbours are eligible
    sinceSeed: 0, // tracks aired since the seed was set
    picks: { total: 0, seed: 0 }, // tracks we picked for this seed, and how many were by the seed artist
    sinceRequest: 0, // tracks since the last listener request (drives "send in requests")
    playedIds: [], // never repeat a track within a show
    recentArtists: [], // most recent first
    recentSongs: [], // songKey of what aired, most recent first: one song isn't played twice close together
    queuedByUs: [], // { id, at } — ids we queued, so we don't mistake them for requests
    pending: [], // listener requests awaiting the booth: { requestedBy, text, intent, at, announcedMiss }
    announcements: [], // lines to say at the next track start
    heldAnnouncement: null, // seed announcement waiting for the requested track to air
  };
}

export class Store {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.file = join(dir, 'state.json');
    this.events = join(dir, 'events.jsonl');
    try {
      this.state = { ...freshState(), ...JSON.parse(readFileSync(this.file, 'utf8')) };
    } catch {
      this.state = freshState();
    }
  }

  save() {
    const tmp = this.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }

  reset() {
    const { dryRun, runs } = this.state;
    this.state = { ...freshState(), dryRun, runs }; // set lists outlive the show
    this.save();
  }

  // Append-only audit log of request outcomes and picks.
  record(kind, data) {
    appendFileSync(this.events, JSON.stringify({ t: new Date().toISOString(), kind, ...data }) + '\n');
  }
}
