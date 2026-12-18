# Tap a place on the Kakao map to open it

Date: 2026-12-18 · Status: approved by Jose (short design)

## Why

Kakao's map shows its own place icons (cafés, restaurants, shops), but tapping one in magomap does
nothing. She mostly wants to save a place she spots while browsing the map, without typing a search.

## What she gets

- **One tap or click on the Kakao map** opens the place under her finger straight away, in the same
  card a long-press choice opens: her own place's page if she has it, otherwise the preview with
  its "add to list" button.
- **Nothing close enough:** the tap does nothing, as today.
- **Tap on one of her own markers:** opens her saved place, as today.
- **Long-press or right-click:** unchanged, the nearby menu.
- **Offline:** a tap does nothing (no request).

## Goals, non-goals, anti-goals

- Goal: one tap from seeing an icon to the place's card with "add to list".
- Non-goal: the OpenStreetMap fallback map (its icons aren't Kakao's); place kinds beyond the
  nearby lookup's six (restaurants, cafés, marts, convenience stores, attractions, lodging).
- Anti-goal: a tap that pans, pinches, long-presses or hits her marker must never also open a
  place; a slow answer for an old tap must never replace what she opened since.

## Constraints

- The icons are drawn into Kakao's map images; the official SDK can't say which one was tapped.
  Kakao's own site uses internal, undocumented services: ruled out (unsupported, may change).
- Each lookup is six Kakao Local category calls and counts six against the per-user search limit.

## Approaches

1. **Tap opens the nearest place directly (picked).** Look up places within about one icon of the
   tap and open the nearest. Feels like Kakao; in a busy street it may open a neighbour, and she
   can long-press for the list.
2. **Tap opens the nearby list** (the long-press menu). Never wrong, but always two taps.
3. **Draw our own clickable markers for Kakao's places** in view. Ruled out: many calls per pan,
   and it duplicates the icons already drawn.

## How (decided)

- The Kakao adapter reports a plain map click (`click` on the map) as a tap with its point; the
  Leaflet adapter reports none. Long-press already cancels its click (`longPress.ts`).
- The nearby route takes an optional radius, bounded on the server (10–50 m; default stays 50 m
  for the menu). The tap asks for about one icon's width at the current zoom, within those bounds.
- The nearest result opens exactly as the menu's choice does (`openPlace` in `MapContextMenu.tsx`:
  her page if saved, else `setPreview` and `/places/preview`), shared rather than copied.
- A newer tap, or the menu opening, drops the answer of an older tap.
- Failures (rate limit, Kakao down) are silent on a tap; the long-press menu still explains them.

## Left to the builder

- The exact pixel-to-metre conversion and the icon width used.
- Whether a click on her marker overlay also reaches the map's `click` (must be checked; if it
  does, the marker wins).
