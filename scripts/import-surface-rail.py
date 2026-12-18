"""Generate static light rail and Peak Tram topology. See DATA_REFRESH.md."""
import csv
from collections import defaultdict
import io
import json
from pathlib import Path
import sys
import zipfile

# Midpoint minutes from the MTR service hours table (morning, evening,
# other weekday, Saturday, Sunday). Opening windows below are approximate.
FREQUENCIES = {
    '505': [8, 9.5, 14, 12, 12], '507': [7.5, 8.5, 15, 11.5, 12.5],
    '610': [9.5, 9.5, 13.5, 12.5, 12], '614': [16, 16, 18, 17.5, 18.5],
    '614P': [11, 11, 14, 15, 16.5], '615': [16.5, 17, 19.5, 18.5, 19.5],
    '615P': [11.5, 11, 15, 13.5, 17.5], '705': [6, 5, 9, 8.5, 9],
    '706': [6, 5.5, 9, 8.5, 9], '751': [9, 9, 11.5, 12.5, 12],
    '761P': [6.5, 6.5, 11.5, 10, 10.5],
}


def topology(stops, lines):
    routes, links = [], []
    for (route, bound), (ids, bands, elapsed) in lines.items():
        first, last = stops[ids[0]], stops[ids[-1]]
        routes.append(dict(route=route, bound=bound, windows=bands, elapsed=elapsed,
                           orig_en=first['name_en'], orig_tc=first['name_tc'],
                           dest_en=last['name_en'], dest_tc=last['name_tc']))
        for seq, pole in enumerate(ids, 1):
            links.append(dict(route=route, bound=bound, stopId=pole, seq=seq))
    return dict(stops=list(stops.values()), routes=routes, links=links)


def light_rail(archive, network):
    with zipfile.ZipFile(archive) as source:
        features = json.loads(source.read('iGeoCOM_POI.geojson'))['features']
    points = defaultdict(list)
    for item in features:
        if item['properties']['TYPE'] == 'LRA':
            points[item['properties']['CHINESENAME'].split('－')[-1]].append(item['geometry']['coordinates'])
    stops, groups = {}, defaultdict(list)
    with open(network, encoding='utf-8-sig') as stream:
        for row in csv.DictReader(stream):
            tc, pole = row['Chinese Name'], row['Stop ID']
            coords = points[tc]
            lng, lat = [round(sum(p[i] for p in coords) / len(coords), 6) for i in [0, 1]]
            stops[pole] = dict(stopId=pole, name_tc=tc, name_en=row['English Name'], lat=lat, lng=lng)
            groups[row['Line Code'], row['Direction']].append((int(row['Sequence']), pole))
    # The CSV splits the two loops at Tin Wing. Riders remain on the same
    # vehicle across the split, so include the through movement in the index.
    lines = {}
    for (line, direction), entries in groups.items():
        if line in {'705', '706'}:
            if direction != '1':
                continue
            tail = sorted(groups[line, '2'])
            assert sorted(entries)[-1][1] == tail[0][1]
            entries = sorted(entries) + tail[1:]
        else:
            entries = sorted(entries)
        am, pm, off, sat, sun = FREQUENCIES[line]
        bands = [[31, 345, 419, off], [31, 420, 569, am], [31, 570, 1019, off],
                 [31, 1020, 1199, pm], [31, 1200, 1440, off],
                 [32, 345, 1440, sat], [64, 345, 1440, sun]]
        lines[line, 'O' if direction == '1' else 'I'] = ([i for _, i in entries], bands, None)
    assert len(stops) >= 68 and len(lines) >= 20
    return topology(stops, lines)


def clock(time):
    h, m, _ = time.split(':')
    return int(h) * 60 + int(m)


def peak_tram(archive):
    with zipfile.ZipFile(archive) as source:
        def rows(file):
            with source.open(file + '.txt') as data:
                yield from csv.DictReader(io.TextIOWrapper(data, encoding='utf-8-sig'))
        routes = {r['route_id'] for r in rows('routes') if r['agency_id'] == 'PTRAM'}
        trips = {t['trip_id'] for t in rows('trips') if t['route_id'] in routes}
        names = dict(zip((str(i) for i in range(99801, 99807)),
                         ['花園道纜車總站', '堅尼地道', '麥當勞道', '梅道', '白加道', '山頂纜車總站']))
        stops = {r['stop_id']: dict(stopId=r['stop_id'], name_en=r['stop_name'].title(),
                 name_tc=names[r['stop_id']], lat=float(r['stop_lat']), lng=float(r['stop_lon']))
                 for r in rows('stops') if r['stop_id'] in names}
        windows, times = defaultdict(list), defaultdict(list)
        for r in rows('frequencies'):
            if r['trip_id'] in trips:
                windows[r['trip_id']].append([127, clock(r['start_time']), clock(r['end_time']),
                                              int(r['headway_secs']) / 60])
        for r in rows('stop_times'):
            if r['trip_id'] in trips:
                times[r['trip_id']].append((int(r['stop_sequence']), r['stop_id'], clock(r['arrival_time'])))
    lines = {}
    for trip, values in times.items():
        values.sort()
        assert len(values) == 6 and windows[trip]
        bound = 'O' if values[0][1] == '99801' else 'I'
        lines['PT', bound] = ([v[1] for v in values], windows[trip], [v[2]-values[0][2] for v in values])
    assert len(lines) == 2
    return topology(stops, lines)


if __name__ == '__main__':
    path = Path(__file__).resolve().parents[1] / 'src/data/surface_rail.json'
    output = {'LRT': light_rail(sys.argv[1], sys.argv[2]), 'PTRAM': peak_tram(sys.argv[3])}
    path.write_text(json.dumps(output, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf8')
