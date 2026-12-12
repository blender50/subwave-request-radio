#!/usr/bin/env bash
# Follow the sidecar and SUB/WAVE together, formatted for queue/request activity.
#   scripts/watch.sh            # from now
#   scripts/watch.sh 30m        # include the last 30 minutes
#   NO_COLOR=1 scripts/watch.sh # plain text
# Needs: docker, jq. Container names can be overridden with SIDECAR=… SUBWAVE=…
set -u
SINCE="${1:-1s}"
SIDECAR="${SIDECAR:-subwave-request-radio}"
SUBWAVE="${SUBWAVE:-subwave}"
# Times in your zone: TZ from the environment, else the TZ line in .env, else the server's own.
[ -z "${TZ:-}" ] && TZ=$(sed -n 's/^TZ=//p' "$(dirname "$0")/../.env" 2>/dev/null | tr -d '"' | head -1)
[ -n "${TZ:-}" ] && export TZ

if [ -z "${NO_COLOR:-}" ] && [ -t 1 ]; then
  C=$'\e[36m' Y=$'\e[33m' R=$'\e[31m' D=$'\e[2m' N=$'\e[0m'
else
  C='' Y='' R='' D='' N=''
fi

# Sidecar: one JSON object per line → one readable line.
sidecar() {
  docker logs -f --since "$SINCE" "$SIDECAR" 2>&1 | jq --unbuffered -Rr --arg c "$C" --arg r "$R" --arg d "$D" --arg n "$N" '
    fromjson? // empty
    | select(.level != "debug")
    | (.t | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601 | localtime | strftime("%H:%M:%S")) as $ts
    | (if .level == "warn" or .level == "error" then $r else $c end) as $col
    | ( if   .msg == "queued"            then "♪ queued     \(.artist) – \(.title)  \($d)(\(.source))\($n)"
        elif .msg == "request"           then "✉ request    \(.who // "anon"): \"\(.text)\"  \($d)→ \(.intent.kind)\(if .intent.adjust then "/" + .intent.adjust else "" end) via \(.intent.via)\($n)"
        elif .msg == "seed"              then "◎ seed       \(if .seed.mode == "song" then "\"" + .seed.title + "\" by " + .seed.artist else .seed.artist end) radio  \($d)(share \(.share // "-"), for \(.seed.requestedBy // "-"))\($n)"
        elif .msg == "made room for a request" then "⇡ made room  removed \(.removed)  \($d)(for \(.for))\($n)"
        elif .msg == "could not move request ahead of our pick" then "⇢ blocked    \(.pick)  \($d)(\(.reason))\($n)"
        elif .msg == "removed our pick"  then "✂ removed    \(.track)  \($d)(\(.why))\($n)"
        elif .msg == "lidarr"            then "＋ lidarr     \(.artist) → \(.result)\(if .album then ": \"" + .album + "\"" else "" end)\(if .retry then " (retry)" else "" end)\(if .err then "  " + .err else "" end)"
        elif .msg == "library gaps"      then "… gaps       around \(.seed): \(.missing | join(", "))"
        elif .msg == "show started" or .msg == "show ended" then "■ \(.msg)  \($d)\(.show.name // "")\($n)"
        elif .msg == "report emailed"    then "✉ report     \(.subject)"
        elif .msg == "nothing left to pick; handing back to the station" then "∅ exhausted  \(.seed.artist) — handing back to the station"
        else "· \(.msg)\(if .err then "  " + .err else "" end)"
        end ) as $line
    | "\($d)\($ts)\($n) \($col)[sidecar]\($n) \($line)"'
}

# SUB/WAVE: controller lines about the queue, requests, plays and webhooks; no Caddy access log.
# --timestamps makes Docker prefix each line with when it was logged, so history shows real times.
subwave() {
  docker logs -f --timestamps --since "$SINCE" "$SUBWAVE" 2>&1 \
    | grep --line-buffered -v 'http.log.access' \
    | grep --line-buffered -E '^[^ ]+ (\[(request|queued|scheduler|webhook|beds|play|djAgentRequest|request-radio|picker|booth)\]|.*operator removed|.*error|.*fail)' \
    | grep --line-buffered -vE 'aborting with incomplete response' \
    | while IFS= read -r line; do
        ts="${line%% *}"; msg="${line#* }"
        printf '%s%s%s %s[subwave]%s %s\n' "$D" "$(date -d "$ts" +%H:%M:%S 2>/dev/null || date +%H:%M:%S)" "$N" "$Y" "$N" "$msg"
      done
}

# On Ctrl-C: drop the trap first (kill 0 also signals this script), stop both streams, exit.
trap 'trap - INT TERM; kill 0 2>/dev/null; exit 130' INT TERM
sidecar &
subwave &
wait
