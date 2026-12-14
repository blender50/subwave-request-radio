Request intros can back-announce a track that a queue move removed (linkPrev is null for request intros)

**Version:** v1.36.0

**What happened**

A listener request was queued behind a station pick. The request's intro was written with that pick as its predecessor. Three seconds later the request was moved to play next (`POST /dj/queue/move`, `to: "next"`), and the station pick was deleted (`DELETE /dj/queue/:trackId` with `qid` + `expectRev`). The intro then aired a back-announce for the deleted track:

```
9:24:07  request    Listener requests: "play Mandalay"
9:24:33  request    [intro written] "And now, as we gently wash out from Elvis Costello's spirited "Goon Squad", here comes … Mandalay with "Flowers Bloom" …"
9:24:36  operator   Moved to play next by the operator: "Flowers Bloom" by Mandalay
9:24:50  operator   Removed from the queue by the operator: "Goon Squad" by Elvis Costello & The Attractions
9:26:00  dj-speak   "And now, as we gently wash out from Elvis Costello's spirited "Goon Squad", here comes … "Flowers Bloom" …"
9:26:25  play       "Flowers Bloom" by Mandalay
```

What actually played before it was "The Glass Bead Game" by Thievery Corporation. "Goon Squad" never aired.

**Why the existing safety net missed it**

`airIntro` already drops a link whose back-announce no longer matches the track that played before it (`shouldDropStaleLink`, queue.ts ~4198), and `takeBackForResend` relies on that for moves (~6298: "The link stays: airIntro already drops one whose back-announce no longer matches what played before it (linkPrev)").

But `linkPrev` is only recorded for picks. queue.ts ~1164:

> `linkPrev` is the track the intro BACK-ANNOUNCES … Null for request intros, which never back-announce.

The model doesn't always follow that. Here the request intro named the queued predecessor. Before #2570 a request rarely had anything moved or removed from in front of it after its intro was written, so this hardly mattered. With `POST /dj/queue/move` and the checked delete, a client that plays requests next (as suggested in #2550) does it on every request that lands behind a pick.

**Suggestion**

Record `linkPrev` for request intros too: the row queued immediately ahead when the intro is written. The existing `shouldDropStaleLink` check then covers them unchanged. It drops the line only if it actually names that track, so request intros that don't back-announce still air.

Context: I run a sidecar (Request Radio, https://github.com/blender50/subwave-request-radio) that moves a listener's request to play next and removes station picks it jumped when the request starts a new run.

Filed as https://github.com/perminder-klair/subwave/issues/2595
