# Known Limitations

## Routing

- Walking uses local sections of the Lands Department 3D pedestrian network where available. Temporary closures, queues and the path between a building pin and its nearest mapped path may differ on site. A remote walking service and then a labelled distance estimate cover unavailable paths.
- For pins inside a mapped building the planner can compare up to three public door candidates. Opening hours, temporary restrictions, floors and the indoor walk are uncertain. A gap over 45 metres without a usable entrance remains labelled separately. Where station entrances have multiple nearly equidistant landings, the planner checks the alternative paths without joining their pavement levels.
- A selected MTR station as a street destination ends at an entrance. Boarding a train adds a station allowance. Indoor routes and transfers remain estimates.
- Map polylines connect journey waypoints and are not turn-by-turn paths.
- Bus and minibus stops within 230 metres of a rail entrance are considered for a walking transfer. Pedestrian routing checks the street leg. Indoor travel uses entrance and station positions plus a time allowance. Elevators, gates and queues may change the actual time.
- Daily and weekly service patterns omit temporary diversions, holiday exceptions and cancellations. Unmatched services use a distance and dwell-time model. The arrival range allows for uncertain waiting, riding and walking times and is not a statistical confidence interval.
- Bus interval samples from HK Bus ETA can be incomplete or affected by prediction errors and shared stops. They adjust ride time only. Frequency-only schedules still use expected waiting rather than an exact departure. The arrival range can therefore differ from a planner offering a specific later departure.
- Roadside interchanges use nearby poles and a walking distance limit. A transfer involving a minibus may approach a terminus up to 330 metres away in a straight line. Beyond 220 metres it must also pass the mapped walking check, with a 450 metre walking limit. Candidates are ranked and capped to bound work. Searching for a number or an ordered combination with `+` reruns the search before ranking. Unscheduled red minibuses are outside the green minibus feed.
- Light Rail and the Peak Tram are timetable estimates. Light Rail opening hours and the time between stops are approximate. Check operating notices for special departures and intermediate Peak Tram stops.

## Comfort model

- Outdoor exposure is derived from walking plus part of waiting time.
- MTR time is used as a proxy for indoor travel.
- Slope and stairs affect walking time. The comfort score does not yet measure actual shade, covered walkways or air conditioning.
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
