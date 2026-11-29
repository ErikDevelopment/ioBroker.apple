# ADR 0020: Apple TV Now Playing Cover

- Status: accepted
- Date: 2026-11-29

## Context

Visualizations want the cover artwork of the item currently playing on an
Apple TV. The pinned SDK (`@basmilius/apple-sdk` 0.13.4) already resolves
artwork through `device.artwork.get(width, height)` and emits
`state.artworkChanged`. A result carries a direct URL, inline image bytes, or
both. The adapter must stay local-only and must not turn untrusted protocol
data into unbounded state values.

## Decision

Add the read-only string state
`devices.appletv.<deviceId>.nowPlaying.cover` with role `media.cover` and
default `''`.

The backend requests 600 px artwork when the item identity
(title, artist, album, app bundle ID) changes and when the SDK reports
`artworkChanged`. When neither title nor album is present, it clears the cover
without a protocol request. Results that arrive after a newer request or after
disconnection are discarded. Unchanged values are not re-published.

Normalization:

- A credential-free `http:`/`https:` URL of at most 2048 characters is
  projected unchanged. The adapter never dereferences it; the consuming
  visualization loads it.
- Otherwise, inline bytes of type `image/jpeg`, `image/png`, or `image/webp`
  with a size of 1 to 524288 bytes become a `data:` URL.
- Everything else clears the cover. Artwork fetch failures keep the last value
  and are not escalated to connection errors.

The cover is cleared on device initialization and published with `ack=true`.

## Alternatives Considered

- Writing image files into the ioBroker file store: avoids large state values
  but needs a `meta` object, file cleanup, and web-adapter path conventions.
  It can be added later without changing this state.
- Fetching remote URLs inside the adapter: would add outbound internet traffic
  to a local-only adapter.

## Consequences

Dashboards can bind `nowPlaying.cover` directly as an image source. A `data:`
value can reach roughly 700 KB; users who log this state into history adapters
should exclude it.

## Validation

Unit tests cover URL preference, unsafe-URL fallback, data-URL encoding, MIME
and size limits, projection and clearing with `ack=true`, the object contract,
and runtime routing per device. Behavior against real hardware is verified
separately before it is described as hardware-validated.
