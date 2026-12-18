"""Build lazy web tiles from Lands Department 3D Pedestrian Network (FGDB).
Run with pyogrio, numpy, pyproj and shapely 2. See docs/DATA_REFRESH.md.
"""
import collections
import gzip
import json
from pathlib import Path
import sys

import numpy as np
import pyogrio
from pyproj import Transformer
import shapely

CREDIT = ("Source: The Government of the Hong Kong SAR, Lands Department, CSDI Portal. "
          "Intellectual property rights belong to the Government and relevant organisations.")
DAYS = {'MON': 1, 'TUE': 2, 'WED': 4, 'THU': 8, 'FRI': 16, 'SAT': 32, 'SUN': 64,
        'ED': 127, 'WD': 31, 'WE': 96}
GRID = 2500  # hundred-thousandths of a degree
DEST = Path(__file__).resolve().parents[1] / 'public/data/footpaths'


def read(gdb, layer, columns=None):
    meta, _, geo, values = pyogrio.raw.read(gdb, layer=layer, columns=columns)
    return geo, dict(zip(meta['fields'], values))


def minutes(clock):
    return int(clock // 100 * 60 + clock % 100)


def schedules(gdb):
    _, times = read(gdb, 'AccessTime')
    _, rows = read(gdb, 'AccessTimeDetails')
    windows = collections.defaultdict(list)
    for i, key in enumerate(rows['AccessTimeID']):
        day = DAYS.get(rows['DayCode'][i])
        if day:
            windows[key].append([day, minutes(rows['FromTime'][i]), minutes(rows['ToTime'][i])])
    return {key: [int(kind == 'OPEN'), windows[key]]
            for key, kind in zip(times['AccessTimeID'], times['AccessTimeType'])}


def build(gdb, dest):
    hours = schedules(gdb)
    geo, fields = read(gdb, 'PedestrianRoute', ['Enabled', 'Location', 'FeatureType',
                       'Shape_Length', 'Direction', 'AccessTimeID'])
    keep = (fields['Enabled'] == 1) & (fields['Location'] != 3)
    parts, idx = shapely.get_parts(shapely.from_wkb(geo[keep]), return_index=True)
    indices = np.flatnonzero(keep)[idx]
    if len(indices) != sum(keep):
        raise ValueError('Review multipart edges before importing')
    # Keep topology in original 3D coordinates. Rounding the display coordinates
    # first would connect bridges to the junction underneath them.
    display = shapely.simplify(parts, 1.1, preserve_topology=False)
    coords = shapely.get_coordinates(display, include_z=True)
    ends = shapely.get_num_coordinates(display).cumsum()
    lon, lat = Transformer.from_crs(2326, 4326, always_xy=True).transform(*coords[:, :2].T)
    xs, ys = [np.rint((v-base)*100000).astype(int).tolist() for v,base in [(lon,114),(lat,22)]]
    xyz = np.rint(np.nan_to_num(coords)*100).astype('int64')
    nodes = {}
    def node(i):
        return nodes.setdefault(tuple(xyz[i]), len(nodes))
    tiles = collections.defaultdict(list)
    start = 0
    for i, end in zip(indices, ends.tolist()):
        if end <= start+1:
            raise ValueError('invalid shape')
        a, b = node(start), node(end-1)
        rise = int(round((int(xyz[end-1,2]) - int(xyz[start,2]))/10))
        key = fields['AccessTimeID'][i]
        schedule = hours[int(key)] if np.isfinite(key) else None
        length = max(1, round(float(fields['Shape_Length'][i])*10))
        x, y = xs[start:end], ys[start:end]
        row = [int(i), a, b, int(fields['FeatureType'][i]), int(fields['Direction'][i]),
               length, rise, schedule or 0, *[v for xy in zip(x,y) for v in xy]]
        for col in range(min(x)//GRID, max(x)//GRID+1):
            for line in range(min(y)//GRID, max(y)//GRID+1):
                tiles[f'{col}_{line}'].append(row)
        start = end
    if len(indices) < 350000:
        raise ValueError('Incomplete pedestrian dataset')
    dest.mkdir(exist_ok=True, parents=True)
    total = 0
    for key, rows in sorted(tiles.items()):
        blob = json.dumps(dict(credit=CREDIT, edges=rows), separators=(',', ':')).encode()
        compressed = gzip.compress(blob, compresslevel=6, mtime=0)
        (dest / (key+'.bin')).write_bytes(compressed)
        total += len(compressed)
    print(len(indices), 'edges,', len(nodes), '3D nodes,', len(tiles), 'tiles,', total, 'bytes')


if __name__ == '__main__':
    build(sys.argv[1], DEST)
