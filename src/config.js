// All settings come from the environment. Secrets never live in the repo.
const env = process.env;

const num = (k, d) => (env[k] === undefined || env[k] === '' ? d : Number(env[k]));
const str = (k, d) => (env[k] === undefined || env[k] === '' ? d : env[k]);
const req = (k) => {
  if (!env[k]) throw new Error(`Missing required env var ${k}`);
  return env[k];
};

export function loadConfig() {
  return {
    port: num('PORT', 7711),
    dataDir: str('DATA_DIR', './data'),
    // Once a day, look up the newest release on GitHub to show "vX.Y.Z available" in the web UI
    updateCheck: str('UPDATE_CHECK', 'true') === 'true',
    logLevel: str('LOG_LEVEL', 'info'),
    dryRun: str('DRY_RUN', 'false') === 'true',

    // Inbound webhook auth: SUB/WAVE sends this verbatim as the Authorization header.
    hookToken: req('HOOK_TOKEN'),

    subwave: {
      url: req('SUBWAVE_URL').replace(/\/$/, '') + '/api',
      adminUser: req('SUBWAVE_ADMIN_USER'),
      adminPass: req('SUBWAVE_ADMIN_PASS'),
      stationPass: str('SUBWAVE_STATION_PASS', ''),
    },

    // The show this runs inside. Matched case-insensitively against activeShow id or name.
    show: str('SHOW_MATCH', 'Request Radio'),
    // Who to credit for runs started from the web UI (empty = no credit).
    operatorName: str('OPERATOR_NAME', ''),
    // Manual artist countries for country requests ("Artist=CA; Other Artist=GB"); win over MusicBrainz.
    countryFixes: str('COUNTRY_FIXES', ''),

    navidrome: {
      url: req('NAVIDROME_URL').replace(/\/$/, ''),
      user: req('NAVIDROME_USER'),
      pass: req('NAVIDROME_PASS'),
    },

    lastfm: { key: str('LASTFM_API_KEY', '') },
    // ListenBrainz similar artists (free, no key) as a second opinion next to Deezer.
    listenbrainz: str('SIMILAR_LISTENBRAINZ', 'true') === 'true',

    lidarr: {
      url: str('LIDARR_URL', '').replace(/\/$/, ''),
      key: str('LIDARR_API_KEY', ''),
      rootFolder: str('LIDARR_ROOT_FOLDER', ''), // path; empty = Lidarr's first root folder
      qualityProfile: str('LIDARR_QUALITY_PROFILE', ''), // name; empty = first
      metadataProfile: str('LIDARR_METADATA_PROFILE', ''), // name; empty = first
      tag: str('LIDARR_TAG', 'request-radio'),
    },
    smtp: {
      host: str('SMTP_HOST', ''),
      port: num('SMTP_PORT', 587),
      secure: str('SMTP_SECURE', ''), // starttls | tls | none; empty = tls on 465, starttls otherwise
      user: str('SMTP_USER', ''),
      pass: str('SMTP_PASS', ''),
      from: str('REPORT_FROM', ''),
    },
    report: {
      to: str('REPORT_TO', ''),
      time: str('REPORT_TIME', '07:30'), // local time (container TZ)
      hours: num('REPORT_HOURS', 24),
      skipEmpty: str('REPORT_SKIP_EMPTY', 'true') === 'true',
    },
    librarian: {
      mode: str('LIDARR_MODE', 'suggest'), // off | suggest (log gaps only) | add
      peersPerRequest: num('LIDARR_ADDS_PER_REQUEST', 1),
      maxPerDay: num('LIDARR_MAX_ADDS_PER_DAY', 3),
      addFrom: str('LIDARR_ADD_FROM', 'everyone'), // everyone | operator (runs started from this web UI)
      missingAction: str('LIDARR_WHEN_MISSING', 'add'), // add | suggest: the requested artist isn't in the library
      relativesAction: str('LIDARR_RELATIVES', 'add'), // add | suggest | off: relatives of an artist you already have
      albumPick: str('LIDARR_ALBUM_PICK', 'popular'), // popular | newest
      peerLimit: num('LIDARR_PEERS_CONSIDERED', 20),
    },

    // Optional OpenAI-compatible endpoint (Ollama: http://<host>:11434/v1) for requests the plain
    // rules can't parse. Empty = rules only.
    llm: {
      url: str('INTENT_LLM_URL', '').replace(/\/$/, ''),
      model: str('INTENT_MODEL', ''), // empty: rules only until a model is chosen
      timeoutS: num('INTENT_TIMEOUT_S', 60),
    },

    // raw = read verbatim in the DJ's voice (meaning survives); styled = LLM rewrites it in persona.
    announceMode: str('ANNOUNCE_MODE', 'raw'),

    // Each run's set list (what aired), saved as a Navidrome playlist on request or automatically.
    playlists: {
      autoSave: str('PLAYLIST_AUTO_SAVE', 'false') === 'true',
      public: str('PLAYLIST_PUBLIC', 'true') === 'true', // visible to every Navidrome user (SUB/WAVE's own, if it signs in as another)
      minTracks: num('PLAYLIST_MIN_TRACKS', 4), // auto-save only runs this long
    },

    timing: {
      requestMatchTimeoutS: num('REQUEST_MATCH_TIMEOUT_S', 120),
      statePollS: num('STATE_POLL_S', 10),
      queueAhead: num('QUEUE_AHEAD', 2), // SUB/WAVE's pair-drain keeps next + successor queued; own both
      // Fill the successor slot just before SUB/WAVE's own picker would (~120s before the on-air
      // track ends), so a request arriving earlier takes that slot and plays after just one track.
      jitLeadS: num('SUCCESSOR_LEAD_S', 150),
      // When a request lands behind our own picks, remove those picks so the request plays next.
      promoteRequests: str('PROMOTE_REQUESTS', 'true') === 'true',
      replacePoorStandIn: str('REPLACE_POOR_STANDIN', 'true') === 'true', // swap a booth stand-in that isn't a relative for the run
      // When the show ends, remove our not-yet-playing picks so they don't spill into the next show.
      clearOnShowEnd: str('CLEAR_ON_SHOW_END', 'true') === 'true',
      stationDeadlineS: num('STATION_PICK_DEADLINE_S', 120),
    },

    shaping: {
      defaultShare: num('DEFAULT_ARTIST_SHARE', 0.3),
      shareSteps: str('SHARE_STEPS', '0.15,0.3,0.5,0.7,1').split(',').map(Number),
      songTopN: num('SONG_TOP_N', 8), // default closeness in song mode
      songTopNSteps: str('SONG_TOP_N_STEPS', '3,5,8,12,20').split(',').map(Number),
      artistGap: num('MIN_ARTIST_GAP', 3), // tracks between repeats of a non-seed artist
      skipFiller: str('SKIP_FILLER', 'true') === 'true', // no intros, skits or interludes as picks
      maxFillMinutes: num('MAX_FILL_MINUTES', 10),
      arrivalCheckMinutes: num('ARRIVAL_CHECK_MINUTES', 3), // how often to look for an ordered artist in the library // longest track to pick from other artists (0 = no cap)
      // Artist radio: a non-peer candidate must share at least this much of the seed's genre profile
      // (rarity-weighted, 0–1). Raise it if picks wander; lower it if it falls back to the seed artist too often.
      similarMinGenre: num('SIMILAR_MIN_GENRE', 0.3),
      // Artist radio with no similar artist in the library: extra tracks by the requested artist before
      // handing back to the station's rotation.
      maxSeedOnly: num('MAX_SEED_ONLY', 1),
      // Keep Christmas tracks out of runs outside the season, unless someone asks for Christmas.
      christmasOffSeason: str('CHRISTMAS_OFF_SEASON', 'true') === 'true',
      christmasOnlyWhenAsked: str('CHRISTMAS_ONLY_WHEN_ASKED', 'false') === 'true', // even in season
      runMaxMinutes: num('RUN_MAX_MINUTES', 0), // end a run this long after the last request or steer; 0 = never
      christmasSeason: str('CHRISTMAS_SEASON', '11-15..12-31'), // MM-DD..MM-DD, may wrap the new year
      promptEvery: num('PROMPT_FOR_REQUESTS_EVERY', 6), // tracks without a request before the DJ asks
    },
  };
}
