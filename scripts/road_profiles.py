"""Derive distances between stops from Transport Department CSDI road lines.
Source and IP: HKSAR Government and the relevant organisations, CSDI Portal.
Only the import step requires numpy, pyproj, pyogrio and shapely 2.
"""
import json
import numpy as np
import pyogrio
import shapely
from pyproj import Transformer

project = Transformer.from_crs(4326, 2326, always_xy=True).transform


def load_lines(gmb_file, bus_gdb):
    lines = {}
    with open(gmb_file, encoding='utf-8-sig') as f:
        for feature in json.load(f)['features']:
            attrs = feature['properties']
            points = np.array(feature['geometry']['coordinates'])
            lines[attrs['ROUTE_ID'],attrs['ROUTE_SEQ']] = np.stack(project(*points[:,:2].T),axis=1)
    meta,_,geoms,values = pyogrio.raw.read(bus_gdb, layer='FB_ROUTE_LINE', columns=['ROUTE_ID','ROUTE_SEQ'])
    columns = dict(zip(meta['fields'],values))
    for route,seq,geom in zip(columns['ROUTE_ID'],columns['ROUTE_SEQ'],geoms):
        parts = shapely.from_wkb(geom)
        # Preserve part order. Nearest-stop projection below checks the
        # endpoints, direction, and cumulative progress against operator poles.
        points = shapely.get_coordinates(shapely.simplify(parts, 2.0, preserve_topology=False))
        if len(points)>1:
            lines[route,seq] = points
    return lines


def estimate_segments(points, stops, provider):
    if points is None:
        return None
    locations = np.stack(project(*np.array(stops).T[::-1]),axis=1)
    vectors = np.diff(points,axis=0)
    lengths = np.linalg.norm(vectors,axis=1)
    offsets = np.r_[0,np.cumsum(lengths)]
    total = offsets[-1]
    if total<100 or np.max(np.linalg.norm(locations[[0,-1]]-points[[0,-1]],axis=1))>180:
        return None
    positions = [0.0]
    for p in locations[1:-1]:
        rel = p-points[:-1]
        frac = np.clip((rel*vectors).sum(axis=1)/np.maximum(.01,lengths**2),0,1)
        dist = np.linalg.norm(rel-vectors*frac[:,None],axis=1)
        measures = offsets[:-1]+lengths*frac
        valid = (measures>positions[-1]+2)&(measures<total-2)&(dist<115)
        if not valid.any():
            # The operator sometimes merges several patterns. Do not assume
            # that an unserved detour lies on the primary alignment.
            positions.append(positions[-1])
            continue
        pos = np.argmin(np.where(valid,dist+0.004*(measures-positions[-1]),np.inf))
        positions.append(measures[pos])
    positions.append(total)
    segments = np.diff(positions)
    direct = np.linalg.norm(np.diff(locations,axis=0),axis=1)
    if np.count_nonzero(segments==0)>.15*len(segments):
        return None
    # Reject incorrect loop projections, even if the two terminal stops match.
    if np.any(segments>np.maximum(4500, direct*4)) or (direct.sum()>total*1.25):
        return None
    segments = np.where(segments<=0, direct*1.3, segments)
    return np.maximum(1,np.rint(segments)).astype(int).tolist()
