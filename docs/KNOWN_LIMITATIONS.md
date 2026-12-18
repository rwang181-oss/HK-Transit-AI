# Known Limitations

## Routing

- Walking sections use the pedestrian routing service when available. A distance-based estimate is shown while waiting or offline.
- Map polylines connect journey waypoints and are not turn-by-turn paths.
- Bus and minibus stops within 230 metres of a rail entrance are considered for a walking transfer. Pedestrian routing checks the street leg. Indoor travel uses entrance and station positions plus a time allowance. Elevators, gates and queues may change the actual time.
- Matched KMB and Citybus trips use scheduled total durations and approximate weekly hours. Segment times, holiday service and transfers remain estimates. Other services use a distance and dwell-time model.

## Comfort model

- Outdoor exposure is derived from walking plus part of waiting time.
- MTR time is used as a proxy for indoor travel.
- Covered walkway, actual shade, air conditioning, slope, stairs and indoor opening hours are not yet attached to street segments.
- Therefore all comfort UI is explicitly labelled as estimated.

## Live data

- Public operator APIs can be unavailable, delayed or rate-limited.
- Fallback wait values are shown as estimates rather than zero.
- Minibus journeys use an estimated wait until the official stop-specific ETA is available. A changed stop ID causes the planner to keep the estimate.
- The local search index includes transit stops and selected Hong Kong landmarks. Other address searches require a separate Nominatim request.
- MTR service hours and running times are inferred from first and last train timetables. Train connections after a feeder ride use estimated waits. Holiday changes, crowding, special services and temporary diversions can affect the journey.
- Ordinary journey suggestions exclude untimed R routes departing the Coliseum or Happy Valley Racecourse. Their timetables depend on events. Route search still includes them.

## Live journey

- GPS tracking runs only in the foreground.
- Speed updates reject poor-accuracy and implausible samples but are still affected by urban-canyon GPS noise.
- Boarding and alighting are not automatically inferred; a manual next-stage control is retained.
- The ETA recalculation does not predict traffic congestion, by product design.

## Native release

- Native in-app MapKit rendering is not implemented in this web handoff.
- No TestFlight/App Store build was produced.
- EAS identifiers are placeholders pending the owner's Apple Developer setup.

## Preparation environment

- Full npm dependency installation and Expo web export could not run because the preparation environment's internal npm registry lacked required packages.
- Core tests, syntax checks and offline structural TypeScript verification were run instead.
