"""Build and validate SAM prompts for mapped at-grade junctions."""
from collections import defaultdict

import cv2
import numpy as np
from shapely import STRtree, union_all
from shapely.geometry import Point
from shapely.ops import substring


def junction_windows(roads):
    """Find shared vertices with three or more distinct outbound road approaches."""
    vertices = defaultdict(list)
    for line, width in roads:
        points = np.asarray(line.coords)[:, :2]
        stations = np.r_[0, np.cumsum(np.linalg.norm(np.diff(points, axis=0), axis=1))]
        for point, station in zip(points, stations):
            vertices[tuple(point)].append((line, width, station))
    index = STRtree([line for line, _ in roads])
    for xy, members in vertices.items():
        if len(members) < 2:
            continue
        node = Point(xy)
        arms, directions = [], []
        for line, width, station in members:
            for sign in (-1, 1):
                end = float(np.clip(station + 14 * sign, 0, line.length))
                if abs(end - station) < 6:
                    continue
                approach = substring(line, station, end)
                point = approach.interpolate(4)
                direction = np.array((point.x - node.x, point.y - node.y))
                length = np.linalg.norm(direction)
                if length <= .01:
                    continue
                direction /= length
                if any(np.dot(direction, other) > .94 for other in directions):
                    continue
                directions.append(direction)
                arms.append((approach, width))
        if len(arms) < 3:
            continue
        corridor = union_all([arm.buffer(width / 2 + 3) for arm, width in arms])
        nearby = index.query(node.buffer(13), predicate="intersects")
        occupied = union_all([roads[int(i)][0].buffer(roads[int(i)][1] / 2 + 2)
                              for i in nearby])
        positives = [node]
        for arm, _ in arms:
            positives.extend((arm.interpolate(4), arm.interpolate(min(8, arm.length - 0.5))))
        negatives = []
        for radius in (7, 10):
            for angle in np.arange(16) * np.pi / 8:
                point = Point(node.x + radius * np.cos(angle), node.y + radius * np.sin(angle))
                if not occupied.covers(point):
                    negatives.append(point)
        yield node, arms, corridor, positives, negatives


def connected_prediction(predicted, inside, valid, pos_pixels, neg_pixels, *, evaluation=None):
    """Keep a component only when it reaches every approach and excludes off-road prompts."""
    positives = predicted[pos_pixels[:, 1], pos_pixels[:, 0]]
    if not positives.all():
        return None
    if len(neg_pixels) and predicted[neg_pixels[:, 1], neg_pixels[:, 0]].any():
        return None
    proposal = predicted if evaluation is None else predicted & evaluation
    if np.count_nonzero(proposal & ~inside) > .15 * np.count_nonzero(proposal):
        return None
    _, components = cv2.connectedComponents((predicted & inside & valid).astype(np.uint8), connectivity=8)
    ids = components[pos_pixels[:, 1], pos_pixels[:, 0]]
    if not ids[0] or not np.all(ids == ids[0]):
        return None
    return components == ids[0]
