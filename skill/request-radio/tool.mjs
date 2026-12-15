// Request Radio — asks the subwave-request-radio sidecar what the show is built around
// (an artist, a song, or open for requests) so the DJ can say so and invite requests.
// Set this to where SUB/WAVE can reach the sidecar before installing the skill:
const SIDECAR_URL = 'http://192.168.1.10:7711';

export const description = 'Get what the Request Radio show is currently built around: an artist, a song, or open for requests. Also who requested it and how many tracks since the last request. Use it to tell listeners what they are on; only invite requests when the show is open for them.';

export default async function requestRadio(ctx, state, services) {
  try {
    const res = await fetch(`${SIDECAR_URL}/status`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return { available: false };
    const s = await res.json();
    if (!s.showActive) return { available: false };
    return {
      available: true,
      mode: s.mode, // "open" | "artist" | "song"
      label: s.label, // e.g. "Foster the People radio"
      airing: s.airing, // "on-air" | "up-next" (its first track hasn't played yet) | null
      seed: s.seed, // { artist, title, requestedBy } or null
      tracksSinceRequest: s.tracksSinceRequest,
    };
  } catch (e) {
    services?.log?.('request-radio: sidecar unreachable', e?.message);
    return { available: false };
  }
}
