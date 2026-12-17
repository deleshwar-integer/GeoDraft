"""The plane Smart Drafting works in, and how it relates to the run's drawing coordinates.

The browser and the engine both work in metres on a transverse Mercator plane centred on the DA with scale 1 at the
centre. The browser has no projection library for the drawing's CRS, so the engine fits the mapping between the two
planes, measures the fit on points it did not use, and sends it only when it is accurate.
"""
from dataclasses import dataclass
from functools import cached_property
from math import atan2, cos, hypot, sin

import numpy as np
from pyproj import CRS, Transformer

# Far below drafting precision. The browser refuses a looser fit as well.
MAX_FIT_ERROR_M = 0.0005
DEGREES = (4, 5, 6)


@dataclass(frozen=True)
class WorkFrame:
    origin: tuple[float, float]
    grid_angle: float = 0.0

    @cached_property
    def _transformer(self):
        lon, lat = self.origin
        crs = CRS.from_proj4(f"+proj=tmerc +lat_0={lat!r} +lon_0={lon!r} +k=1 +ellps=WGS84 +units=m +type=crs")
        return Transformer.from_crs("EPSG:4326", crs, always_xy=True)

    def to_local(self, points) -> np.ndarray:
        points = np.asarray(points, dtype=float).reshape(-1, 2)
        east, north = self._transformer.transform(points[:, 0], points[:, 1], errcheck=True)
        c, s = cos(self.grid_angle), sin(self.grid_angle)
        return np.column_stack((east * c + north * s, north * c - east * s))

    def to_lonlat(self, points) -> np.ndarray:
        points = np.asarray(points, dtype=float).reshape(-1, 2)
        c, s = cos(self.grid_angle), sin(self.grid_angle)
        x, y = points[:, 0], points[:, 1]
        lon, lat = self._transformer.transform(x * c - y * s, x * s + y * c, direction="INVERSE", errcheck=True)
        return np.column_stack((lon, lat))


def _terms(x, y, degree):
    return np.column_stack([x ** (order - j) * y ** j for order in range(degree + 1) for j in range(order + 1)])


def grid_angle(projection, origin) -> float:
    """Angle from true east to the drawing's +X axis, so ortho and typed offsets follow the DXF axes."""
    frame = WorkFrame(tuple(origin))
    (lon, lat), (lon_n, lat_n) = frame.to_lonlat([(0, 0), (0, 10)])
    x0, y0 = projection.drawing_xy(lon, lat)
    x1, y1 = projection.drawing_xy(lon_n, lat_n)
    # True north points at this angle in the drawing. Straight up means the axes agree.
    return atan2(1, 0) - atan2(y1 - y0, x1 - x0)


def drawing_frame(frame: WorkFrame, projection, reach_m: float) -> dict | None:
    """Two polynomials between work metres and drawing X/Y, or None when no fit is accurate enough."""
    steps = np.linspace(-1, 1, 15)
    u, v = (axis.ravel() for axis in np.meshgrid(steps, steps))
    shifted = (steps[:-1] + steps[1:]) / 2
    cu, cv = (axis.ravel() for axis in np.meshgrid(shifted, shifted))

    def project(x, y):
        lonlat = frame.to_lonlat(np.column_stack((x, y)) * reach_m)
        return np.column_stack(projection.drawing_xy(lonlat[:, 0], lonlat[:, 1]))

    centre = project(np.zeros(1), np.zeros(1))[0]
    target, check = project(u, v) - centre, project(cu, cv) - centre
    for degree in DEGREES:
        forward = np.linalg.lstsq(_terms(u, v, degree), target, rcond=None)[0]
        size = hypot(forward[1, 0], forward[2, 0])
        scaled = target / size
        back = np.linalg.lstsq(_terms(scaled[:, 0], scaled[:, 1], degree), np.column_stack((u, v)) * reach_m, rcond=None)[0]
        ahead = np.abs(_terms(cu, cv, degree) @ forward - check).max() * projection.metres_per_unit
        behind = np.abs(_terms(*(check / size).T, degree) @ back - np.column_stack((cu, cv)) * reach_m).max()
        error = float(max(ahead, behind))
        if error <= MAX_FIT_ERROR_M:
            info = projection.candidate.info
            return {
                "crs": {"id": info["id"] if info["authority"] else "custom", "name": info["name"]}, "unit": projection.drawing_unit,
                "reach_m": float(reach_m), "degree": degree, "centre_xy": centre.tolist(), "max_error_m": error,
                "to_drawing": {"x": forward[:, 0].tolist(), "y": forward[:, 1].tolist()},
                "to_work": {"x": back[:, 0].tolist(), "y": back[:, 1].tolist()},
            }
    return None
