"""Refresh local Hong Kong station/POI and bus estimates from the two official ZIP files.
Usage: python3 scripts/import-public-data.py iGeoCom.zip gtfs.zip [mtr-hours-directory]
Sources and matching rules are documented in docs/DATA_REFRESH.md.
"""
import csv
import hashlib
import io
import json
import re
import statistics
import sys
import zipfile
from collections import defaultdict
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / 'src' / 'data'


def read(name):
    return json.loads((DATA / name).read_text(encoding='utf-8'))


def write(name, value):
    (DATA / name).write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')


def import_locations(archive):
    with zipfile.ZipFile(archive) as source:
        features = json.loads(source.read('iGeoCOM_POI.geojson'))['features']
    rail, places, exits = {}, [], defaultdict(list)
    for feature in features:
        item = feature['properties']
        tc, en = item['CHINESENAME'], item['ENGLISHNAME']
        lng, lat = feature['geometry']['coordinates'][:2]
        if item['TYPE'] == 'MTA':
            match = re.fullmatch(r'(香港鐵路.+站)-([A-Z][0-9]*)進出口', tc or '')
            if match:
                exits[match[1]].append([match[2], lat, lng])
        if item['TYPE'] == 'RSN':
            rail[tc] = [lat, lng]
        if item['TYPE'] in {'MAL', 'TEI', 'HOS', 'MUS', 'PAR', 'LIB', 'STD', 'CHL'} and tc and en:
            places.append([tc, en, lat, lng])
    positions = {r['code']: rail['香港鐵路' + r['tc'].replace('茘', '荔') + '站']
                 for r in read('mtr_stations.json') if r['code']}
    if len(positions) < 90 or len(places) < 500:
        raise ValueError('Incomplete iGeoCom archive')
    entrances = {r['code']: sorted(exits['香港鐵路' + r['tc'].replace('茘', '荔') + '站'])
                 for r in read('mtr_stations.json') if r['code']}
    if sum(map(len, entrances.values())) < 400:
        raise ValueError('Incomplete station entrances')
    write('mtr_exits.json', entrances)
    write('mtr_positions.json', positions)
    write('places.json', places)
    print(f'{len(positions)} rail stations and {len(places)} local places')


def import_rail_hours(directory):
    """Extract first and last trains from MTR service hours pages saved by station ID."""
    stations = {r['id']: r['code'] for r in read('mtr_stations.json') if r['code']}
    times = defaultdict(dict)
    for number, code in stations.items():
        page = Path(directory) / (number + '.html')
        if not page.is_file():
            continue  # Airport Express shares three stations with the Tung Chung line
        html = re.sub(r'<!--.*?-->', '', page.read_text(encoding='utf-8'), flags=re.S)
        if f'class="js_station_{number}"' not in html:
            raise ValueError('Different station returned for ' + code)
        for line, table in re.findall(r'<h2 class="trainLine (\w+)".*?>(.*?)</table>', html, re.S):
            for row in re.findall(r'<tr[^>]*>(.*?)</tr>', table, re.S):
                dest = re.search(r'js_station_(\d+)', row)
                clocks = re.findall(r'>\s*(\d{4})\s*<', row)
                if not dest or dest[1] not in stations or len(clocks) != 2:
                    continue
                first, last = [int(x[:2]) * 60 + int(x[2:]) for x in clocks]
                times[line].setdefault(code, {})[stations[dest[1]]] = [first, last + (1440 if last < first else 0)]
    if len({stop for line in times.values() for stop in line}) < 90:
        raise ValueError('Not enough MTR service hours pages')
    write('mtr_hours.json', times)


def minutes(value):
    hour, minute, _ = map(int, value.split(':'))
    return 60 * hour + minute


def service_ranges(times):
    # Keep separate peak periods and merge identical hours across weekdays.
    ranges = defaultdict(int)
    for day in range(7):
        merged = []
        for start, end, weekdays in sorted(times):
            if not weekdays[day]:
                continue
            if merged and start <= merged[-1][1] + 60:
                merged[-1][1] = max(merged[-1][1], end)
            else:
                merged.append([start, end])
        for start, end in merged:
            ranges[start, end] |= 1 << day
    return [[mask, start, end] for (start, end), mask in ranges.items()]


def timetable(source):
    def rows(name):
        with source.open(name + '.txt') as stream:
            yield from csv.DictReader(io.TextIOWrapper(stream, encoding='utf-8-sig'))

    days = 'monday tuesday wednesday thursday friday saturday sunday'.split()
    calendar = {r['service_id']: tuple(int(r[day]) for day in days) for r in rows('calendar')}
    stops = {r['stop_id']: (float(r['stop_lat']), float(r['stop_lon'])) for r in rows('stops')}
    buses = {r['route_id']: (r['agency_id'].replace('LWB', 'KMB').split('+'), r['route_short_name'])
             for r in rows('routes') if r['route_type'] == '3'}
    trips = {r['trip_id']: (r['route_id'], calendar[r['service_id']])
             for r in rows('trips') if r['route_id'] in buses}
    last = {r['trip_id']: minutes(r['end_time']) for r in rows('frequencies')}
    groups = defaultdict(list)
    current_trip = None
    # Each timed terminal pair encloses one ordered stop sequence.
    for row in rows('stop_times'):
        trip = row['trip_id']
        if trip not in trips:
            continue
        if row['stop_sequence'] == '1':
            current_trip = trip
            ids = []
            start = minutes(row['departure_time'])
        if current_trip != trip or int(row['stop_sequence']) != len(ids) + 1:
            raise ValueError(f'Invalid GTFS stop sequence for {trip}')
        ids.append(row['stop_id'])
        if row['drop_off_type'] == '0' and row['arrival_time'] and row['pickup_type'] == '1':
            route, weekdays = trips[trip]
            duration = minutes(row['arrival_time']) - start
            if 0 < duration < 360 and any(weekdays):
                groups[route, tuple(ids)].append((start, last.get(trip, start), weekdays, duration))
    lookup = defaultdict(list)
    for (route, ids), times in groups.items():
        agencies, code = buses[route]
        duration = statistics.median(x[3] for x in times)
        ranges = service_ranges([x[:3] for x in times])
        for agency in agencies:
            if agency == 'GMB':
                # Minibus numbers repeat across districts. Use the TD route ID
                # and exact ordered stop IDs, including repeated stops on loops.
                lookup[agency, route, ids].append((duration, ranges))
            else:
                lookup[agency, code].append(([stops[i] for i in ids], duration, ranges))
    return lookup


def close(a, b):
    return ((a[0] - b[0]) * 111000) ** 2 + ((a[1] - b[1]) * 103000) ** 2 <= 160 ** 2


def match_score(actual, reference):
    # Do not transfer a schedule across opposite directions or short workings.
    if not close(actual[0], reference[0]) or not close(actual[-1], reference[-1]):
        return 0
    cursor = count = 0
    for point in actual:
        for i in range(cursor, min(cursor + 4, len(reference))):
            if close(point, reference[i]):
                cursor = i + 1
                count += 1
                break
    return count / max(len(actual), len(reference))


def import_bus_times(archive):
    with zipfile.ZipFile(archive) as source:
        lookup = timetable(source)
    matches = {}
    for provider in ['KMB', 'CTB', 'GMB']:
        data = read(provider.lower() + '.json')
        stops = {s['stopId']: (s['lat'], s['lng']) for s in data['stops']}
        routes = defaultdict(list)
        for link in data['routeStops']:
            routes[link['route'], link['bound'], link.get('service_type', '1')].append(link)
        for (code, bound, variant), links in routes.items():
            ids = [r['stopId'] for r in sorted(links, key=lambda r: r['seq'])]
            coords = [stops[i] for i in ids if i in stops]
            if len(coords) < 2:
                continue
            if provider == 'GMB':
                choices = [(1.0, duration, ranges) for duration, ranges in
                           lookup[provider, links[0]['sourceRouteId'], tuple(ids)]]
            else:
                choices = [(match_score(coords, ref), duration, ranges)
                           for ref, duration, ranges in lookup[provider, code]]
            best = max((c[0] for c in choices), default=0)
            if best < 0.82:
                continue
            candidates = [c for c in choices if c[0] == best]
            duration = statistics.median(c[1] for c in candidates)
            windows = [w for c in candidates for w in c[2]]
            key = f'{provider}:{code}:{bound}' + (f':serviceType={variant}' if variant != '1' else '')
            fingerprint = hashlib.sha256(','.join(ids).encode()).hexdigest()[:16]
            matches[key] = [fingerprint, duration, windows]
    if len(matches) < 1000:
        raise ValueError('Too few matching bus routes')
    write('bus_times.json', matches)
    print(f'{len(matches)} directions with GTFS times')


if __name__ == '__main__':
    import_locations(sys.argv[1])
    import_bus_times(sys.argv[2])
    if len(sys.argv) > 3:
        import_rail_hours(sys.argv[3])
