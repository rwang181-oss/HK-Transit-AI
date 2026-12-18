"""Public door candidates for building pins, from a Geofabrik Hong Kong PBF.

Data © OpenStreetMap contributors, ODbL 1.0. See docs/DATA_REFRESH.md.
Requires osmium and shapely 2. Building footprints stay separate from the
Lands Department pedestrian graph. No new street junctions are inferred.
"""
import gzip
import json
from pathlib import Path
import sys

import osmium
import shapely


CREDIT = '© OpenStreetMap contributors https://www.openstreetmap.org/copyright (ODbL 1.0)'
OUTPUT = Path(__file__).resolve().parents[1] / 'public/data/entrances.bin'


def public(tags):
    return (tags.get('foot', tags.get('access', 'yes')) in ('yes', 'public', 'designated', 'permissive')
            and tags.get('opening_hours', '24/7') == '24/7'
            and not any(k in tags for k in ('access:conditional', 'foot:conditional')))


def point(p):
    return round((p.lon - 114)*100000), round((p.lat - 22)*100000)


class Entrances(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.doors = []
        self.buildings = []
        self.tree = None

    def node(self, n):
        tags = n.tags
        if tags.get('entrance') not in ('yes', 'main', 'public'):
            return
        if (not public(tags) or tags.get('amenity') == 'parking_entrance' or
                tags.get('level', '0') not in ('0', 'G', 'ground') or tags.get('exit') == 'only'
                or tags.get('barrier') in ('lift_gate', 'turnstile') or tags.get('emergency') == 'yes'):
            return
        self.doors.append(point(n.location))

    def area(self, a):
        tags = a.tags
        site = tags.get('amenity') in ('hospital', 'university', 'college', 'arts_centre', 'library') or tags.get('shop') == 'mall'
        if not site and tags.get('building') in (None, 'no', 'construction', 'roof', 'garage', 'carport', 'shed'):
            return
        if tags.get('access') in ('no', 'private', 'permit') or tags.get('parking'):
            return
        if self.tree is None:
            self.tree = shapely.STRtree([shapely.Point(xy) for xy in self.doors])
        for ring in a.outer_rings():
            holes = [[point(n) for n in inner] for inner in a.inner_rings(ring)]
            poly = shapely.Polygon([point(n) for n in ring], holes)
            if not poly.is_valid:
                poly = poly.buffer(0)
            if poly.geom_type != 'Polygon' or poly.area < 300:
                continue
            # Include doors on inner facades, but not an adjoining building.
            ids = self.tree.query(poly, predicate='covers')
            doors = sorted(set(self.doors[i] for i in ids))
            if not doors:
                continue
            shape = poly.simplify(0.8)
            rings = [[round(v) for xy in list(s.coords)[:-1] for v in xy]
                     for s in [shape.exterior, *shape.interiors]]
            self.buildings.append([list(map(round, poly.bounds)), doors, rings, int(site)])


if __name__ == '__main__':
    data = Entrances()
    data.apply_file(sys.argv[1], locations=True, idx='flex_mem')
    if len(data.buildings) < 300:
        raise ValueError('Incomplete extract')
    raw = json.dumps(dict(credit=CREDIT, buildings=sorted(data.buildings)), separators=(',', ':')).encode()
    OUTPUT.write_bytes(gzip.compress(raw, mtime=0))
    print(len(data.buildings), 'footprints,', sum(len(b[1]) for b in data.buildings), 'door candidates')
