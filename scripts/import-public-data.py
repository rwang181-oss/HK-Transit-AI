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
    # A departure at one clock time isn't an hour-long service window.
    bands = defaultdict(int)
    for start, end, weekdays, _, frequency in times:
        key = start, end, frequency
        bands[key] |= sum(v << day for day, v in enumerate(weekdays))
    return [[mask, start, end, headway] for (start, end, headway), mask in sorted(bands.items())]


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
    freq = defaultdict(list)
    for row in rows('frequencies'):
        freq[row['trip_id']].append((minutes(row['start_time']), minutes(row['end_time']),
                                     round(int(row['headway_secs'])/60, 2)))
    groups = defaultdict(list)
    current_trip = None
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
                for a,b,h in freq[trip] or [(start,start,0)]:
                    groups[route, tuple(ids), trip.split('-')[1]].append((a,b,weekdays,duration,h))
    lookup = defaultdict(list)
    for (route, ids, direction), times in groups.items():
        agencies, code = buses[route]
        duration = statistics.median(x[3] for x in times)
        ranges = service_ranges(times)
        for agency in agencies:
            key = (agency, route, ids) if agency == 'GMB' else (agency, code)
            lookup[key].append(([stops[i] for i in ids], duration, ranges, (int(route), int(direction))))
    return lookup


def gap(a, b):
    return ((a[0] - b[0])*111000)**2 + ((a[1] - b[1])*103000)**2


def align(actual, reference, radius=100):
    # Longest ordered match, then shortest distance. Never jump across the
    # return leg of a loop to compensate for a missing outbound stop.
    prev = [(0, 0, ())]*(len(reference)+1)
    for i,a in enumerate(actual):
        curr = [prev[0]]
        for j,b in enumerate(reference):
            best = max(prev[j+1], curr[-1])
            dist = gap(a, b)
            terminal = (i == j == 0 or (i == len(actual)-1 and j == len(reference)-1))
            if dist <= (160 if terminal else radius)**2:
                n,err,matched = prev[j]
                best = max(best, (n+1,err-dist,matched+((i,j),)))
            curr.append(best)
        prev = curr
    return list(prev[-1][2])


def city_pattern(coords, ref, duration, bands):
    """Citybus splits some loops into two operator directions. Match a
    continuous ordered section and move its service clock to the split."""
    pairs = align(coords, ref)
    # Operator pole coordinates can be at opposite ends of a terminus.
    # Only relax the radius for a complete, ordered, endpoint-anchored run.
    if (len(pairs) < .82 * max(len(coords),len(ref)) and
            gap(coords[0],ref[0]) <= 160**2 and gap(coords[-1],ref[-1]) <= 160**2):
        wider = align(coords, ref, 160)
        if len(wider) >= .82 * max(len(coords),len(ref)):
            pairs = wider
    if len(pairs) < 2:
        return None
    first, last = pairs[0][1], pairs[-1][1]
    whole = first == 0 and last == len(ref)-1
    if not whole:
        # Require an end anchored on the GTFS trip and no internal fragments.
        if first > 1 and last < len(ref)-2:
            return None
        if pairs[0][0] > 1 or pairs[-1][0] < len(coords)-2:
            return None
    size = last-first+1
    score = len(pairs)/max(len(coords), size)
    if score < .82 and not (score >= .6 and len(pairs) >= .9*min(size,len(coords))):
        return None
    if not whole:
        # Only the two terminals have published times in this feed.
        # Interpolate the clock from the ordered stops including dwell.
        progress = [0]
        for a,b in zip(ref, ref[1:]):
            progress.append(progress[-1] + 0.6 + gap(a,b)**.5 / 300)
        offset = round(duration*progress[first]/progress[-1])
        duration = max(1, round(duration*(progress[last]-progress[first])/progress[-1], 2))
        bands = [[mask, a+offset, b+offset, h] for mask,a,b,h in bands]
    return score, duration, bands, [i for i,_ in pairs], (first,last) if not whole else None


def import_bus_times(archive, road_files=None):
    with zipfile.ZipFile(archive) as source:
        lookup = timetable(source)
    if road_files:
        from road_profiles import load_lines, estimate_segments
        road_lines = load_lines(*road_files)
    previous = {} if road_files or not (DATA / 'bus_times.json').exists() else read('bus_times.json')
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
            if len(coords) != len(ids) or len(ids)<2:
                continue
            source = (provider, links[0]['sourceRouteId'], tuple(ids)) if provider=='GMB' else (provider,code)
            candidates = []
            for ref, duration, bands, shape in lookup[source]:
                span = None
                if provider == 'CTB':
                    pattern = city_pattern(coords, ref, duration, bands)
                    if not pattern:
                        continue
                    score, duration, bands, matched, span = pattern
                else:
                    if provider == 'GMB':
                        matched = list(range(len(ids)))
                    else:
                        if gap(coords[0],ref[0]) > 160**2 or gap(coords[-1],ref[-1]) > 160**2:
                            continue
                        matched = [i for i, _ in align(coords, ref)]
                    score = len(matched)/max(len(ids),len(ref))
                    if score < .82:
                        continue
                # A Citybus stop list can be a superset of daytime, early
                # and night patterns. Attach each window only to its stops.
                weight = sum(bin(mask).count('1')*(b-a+1) for mask,a,b,_ in bands)
                candidates.append((score,weight,duration,bands,shape,matched,span,ref))
            if not candidates:
                continue
            best = max(c[0] for c in candidates)
            if provider!='CTB':
                candidates = [c for c in candidates if c[0]==best]
            primary = max(candidates,key=lambda c:(c[1],c[0]))
            duration = primary[2] if provider=='CTB' else statistics.median(c[2] for c in candidates)
            windows = []
            for score,weight,_,bands,shape,matched,_,_ in sorted(candidates,key=lambda c:-c[1]):
                missing = sorted(set(range(len(ids)))-set(matched))
                # Protect against serving skipped stops on alternate branches.
                if provider=='CTB' and missing:
                    windows += [w+[missing] for w in bands]
                else:
                    windows += bands
            key = f'{provider}:{code}:{bound}' + (f':serviceType={variant}' if variant != '1' else '')
            fingerprint = hashlib.sha256(','.join(ids).encode()).hexdigest()[:16]
            timing = [fingerprint,duration,windows]
            if road_files:
                span = primary[6]
                if span:
                    full = estimate_segments(road_lines.get(primary[4]),primary[7],provider)
                    segments = full[span[0]:span[1]] if full and span[1]-span[0]==len(coords)-1 else None
                else:
                    segments = estimate_segments(road_lines.get(primary[4]),coords,provider)
                if segments:
                    timing.append(segments)
            elif (len(previous.get(key, [])) > 3 and previous[key][0] == fingerprint
                  and previous[key][1] == duration):
                timing.append(previous[key][3])
            matches[key] = timing
    if len(matches) < 1000:
        raise ValueError('Too few matching bus routes')
    write('bus_times.json', matches)
    print(f'{len(matches)} timed directions and {sum(len(v)>3 for v in matches.values())} road profiles')


if __name__ == '__main__':
    if sys.argv[1] == '--roads':
        import_bus_times(sys.argv[2], sys.argv[3:5])
    else:
        import_locations(sys.argv[1])
        import_bus_times(sys.argv[2], sys.argv[4:6])
        if len(sys.argv) > 3:
            import_rail_hours(sys.argv[3])
