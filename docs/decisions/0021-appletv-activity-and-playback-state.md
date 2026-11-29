# ADR 0021: Apple TV Activity And Playback State

- Status: accepted
- Date: 2026-11-29

## Context

Automations such as a "cinema mode" need to distinguish an Apple TV that is
off, on without playback, paused, or playing. The existing contract offers
`power.state` (the SDK attention state: `unknown`, `asleep`, `screensaver`,
`awake`, `idle`) and the boolean `nowPlaying.isPlaying`, which cannot tell a
paused item from an empty player. The SDK exposes the MediaRemote
`PlaybackState.Enum` (Unknown, Playing, Paused, Stopped, Interrupted, Seeking).

## Decision

Add two read-only string states with closed vocabularies in `common.states`:

- `devices.appletv.<deviceId>.nowPlaying.state`: the normalized playback
  state `unknown`, `playing`, `paused`, `stopped`, `interrupted`, or
  `seeking`. Enum values outside 1 through 5 map to `unknown`.
- `devices.appletv.<deviceId>.activity`: a derived summary for simple
  automations:
    1. `off` when `power.state` is `asleep`, regardless of stale playback data;
    2. `playing` for `playing`/`seeking` playback or `isPlaying`;
    3. `paused` for `paused`/`interrupted` playback;
    4. `unknown` when both power and playback are unknown;
    5. `on` otherwise.

Both default to `unknown`, use role `text`, and are written with `ack=true`
from every snapshot projection. `power.state` and `nowPlaying.isPlaying` stay
unchanged for existing bindings.

## Alternatives Considered

- Overloading `nowPlaying.isPlaying` or role `media.state` with strings would
  break existing boolean bindings.
- Mapping power into `nowPlaying.state` would mix device power with media
  transport; the summary lives in `activity` instead.

## Validation

Unit tests cover the enum mapping, every activity rule including the
asleep-overrides-playback case, the object contract with closed vocabularies,
and projection with `ack=true`. Real-hardware behavior is verified separately.
