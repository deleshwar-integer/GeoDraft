"""Ramp moment localization, partial-area fitting, and conservative evidence fusion."""
from dataclasses import asdict, dataclass, replace

import numpy as np
from numpy.polynomial.legendre import leggauss
from scipy.optimize import least_squares


MODES = ("none", "quadratic", "zernike", "pae", "hybrid", "adaptive")
RADIUS = 2
SCALE = RADIUS + .5
RAMP_HALF_WIDTH_PX = .9  # Fixed POC assumption about the image point spread function.
MAX_RESIDUAL = .22
OFFSETS = np.arange(-RADIUS, RADIUS + 1)
XY = np.stack(np.meshgrid(OFFSETS, OFFSETS), axis=-1)
AREA_NODES, AREA_WEIGHTS = leggauss(12)

# Integrate each moment kernel over pixel cells clipped to the unit disk.
sub = (np.arange(40) + .5)/40 - .5
sub_xy = np.stack(np.meshgrid(sub, sub), axis=-1)
disk_xy = (XY[..., None, None, :] + sub_xy) / SCALE
radius2 = np.sum(disk_xy**2, axis=-1)
inside = radius2 <= 1
M11 = np.mean(disk_xy * inside[..., None], axis=(2, 3))
M20 = np.mean((2*radius2 - 1) * inside, axis=(2, 3))
DISK_WEIGHTS = inside.mean(axis=(2, 3))
M20 -= M20.sum() * DISK_WEIGHTS / DISK_WEIGHTS.sum()


@dataclass(frozen=True)
class RefinementSettings:
    mode: str = "none"
    disagreement_px: float = .65
    min_contrast: float = 10.
    max_displacement_px: float = 2.
    diagnostics: bool = True

    def __post_init__(self):
        if (self.mode not in MODES or not 0 < self.disagreement_px <= 4 or
                not 0 < self.min_contrast <= 255 or not 0 < self.max_displacement_px <= 4):
            raise ValueError("Refinement needs a supported mode, positive contrast up to 255, "
                             "and positive pixel thresholds up to four.")


@dataclass(frozen=True)
class Estimate:
    method: str
    pixel: tuple | None = None
    normal: tuple | None = None
    contrast: float | None = None
    residual: float | None = None
    evidence_quality: float | None = None
    curvature_per_px: float | None = None
    reason: str | None = None

    @property
    def valid(self):
        return self.pixel is not None and self.reason is None


def neighborhood(lab, valid, origin, normal):
    center = np.rint(origin).astype(int)
    x, y = center
    h, w = valid.shape
    if not (RADIUS <= x < w-RADIUS and RADIUS <= y < h-RADIUS):
        return None
    ys, xs = slice(y-RADIUS, y+RADIUS+1), slice(x-RADIUS, x+RADIUS+1)
    if not valid[ys, xs].all():
        return None
    colors = lab[ys, xs]
    signed = XY @ normal
    difference = np.median(colors[signed >= 1.], axis=0) - np.median(colors[signed <= -1.], axis=0)
    length = float(np.linalg.norm(difference))
    values = colors @ (difference/max(length, 1e-6))
    return center, values


def photometric_fit(values, fraction):
    f = fraction - fraction.mean()
    v = values - values.mean()
    contrast = float((f*v).sum() / max((f*f).sum(), 1e-9))
    return v - contrast*f, contrast


def evaluated(method, pixel, normal, residuals, contrast, curvature=None):
    residual = float(np.sqrt(np.mean(residuals**2)))
    quality = max(0., 1-residual/max(abs(contrast), 1e-6))
    return Estimate(method, tuple(map(float, pixel)), tuple(map(float, normal)), float(contrast),
                    residual, float(quality), curvature)


def zernike(center, values, origin, signed_normal):
    vector = np.sum(values[..., None]*M11, axis=(0, 1))
    length = float(np.linalg.norm(vector))
    if length < 1e-6:
        return Estimate("zernike", reason="Insufficient first-order moment.")
    normal = vector / length
    ratio = float(np.sum(values*M20)/length)
    width2 = (RAMP_HALF_WIDTH_PX/SCALE)**2
    discriminant = (1-width2)**2 - 2*width2*ratio
    if discriminant < 0:
        return Estimate("zernike", reason="Moment ratio is outside the ramp model.")
    # Rationalized form of Renshaw and Christian equation 41.
    distance = SCALE * 2*ratio/(1-width2+np.sqrt(discriminant))
    if abs(distance) + RAMP_HALF_WIDTH_PX >= SCALE:
        return Estimate("zernike", reason="Ramp transition extends outside the moment disk.")
    fraction = np.clip(.5 + (XY @ normal - distance)/(2*RAMP_HALF_WIDTH_PX), 0, 1)
    residuals, contrast = photometric_fit(values, fraction)
    displacement = (distance - (origin-center) @ normal)/(signed_normal @ normal) if abs(
        signed_normal @ normal) >= .75 else 0.
    result = evaluated("zernike", origin+displacement*signed_normal, normal, residuals, contrast)
    if abs(signed_normal @ normal) < .75:
        result = replace(result, reason="Moment orientation disagrees with the boundary normal.")
    return result


def partial_area(center, values, origin, signed_normal, *, allow_curve=False):
    # Express the edge as u = a + b*v + c*v² along the dominant normal axis.
    # Integrate the illuminated area in each pixel square over the transverse axis.
    u = int(np.argmax(np.abs(signed_normal)))
    v = 1-u
    across, along = XY[..., u], XY[..., v]
    nodes = along[..., None] + .5*AREA_NODES
    slope = float(-signed_normal[v]/signed_normal[u])
    seed = origin-center
    intercept = float(seed[u] - slope*seed[v])

    def fraction(parameters):
        a, b = parameters[:2]
        c = parameters[2] if len(parameters) == 3 else 0.
        threshold = a + b*nodes + c*nodes**2
        return .5*(np.clip(across[..., None]+.5-threshold, 0, 1) @ AREA_WEIGHTS)

    def error(parameters):
        residuals, _ = photometric_fit(values, fraction(parameters))
        return residuals.ravel()

    straight = least_squares(error, [np.clip(intercept, -1.49, 1.49), slope],
                             bounds=([-1.5, -1.4], [1.5, 1.4]), max_nfev=25)
    if not straight.success:
        return Estimate("pae", reason="Straight partial-area fit did not converge.")
    params = straight.x
    if allow_curve:
        curved = least_squares(error, [*params, 0.], bounds=([-1.5, -1.4, -.25], [1.5, 1.4, .25]),
                               max_nfev=30)
        if (curved.success and abs(curved.x[2]) >= .015 and abs(curved.x[2]) < .245 and
                np.linalg.norm(curved.fun) < .70*np.linalg.norm(straight.fun)):
            params = curved.x
    a, b = params[:2]
    c = float(params[2]) if len(params) == 3 else 0.
    # Find the crossing on the same signed normal through the original seed.
    roots = np.roots([c*signed_normal[v]**2,
                      (b+2*c*seed[v])*signed_normal[v]-signed_normal[u],
                      a+b*seed[v]+c*seed[v]**2-seed[u]])
    real = [float(root.real) for root in roots if abs(root.imag) < 1e-8]
    if not real:
        return Estimate("pae", reason="Partial-area edge does not cross the candidate normal.")
    position = origin + min(real, key=abs)*signed_normal
    tangent_slope = b + 2*c*(position[v]-center[v])
    direction = np.empty(2)
    direction[u], direction[v] = 1, -tangent_slope
    direction /= np.linalg.norm(direction)
    residuals, contrast = photometric_fit(values, fraction(params))
    curvature = (float(np.sign(signed_normal[u])*2*c/(1+tangent_slope**2)**1.5) if c else None)
    return evaluated("pae", position, direction*np.sign(contrast), residuals, abs(contrast), curvature)


def validate(estimate, origin, normal, settings):
    if not estimate.valid:
        return estimate
    reason = None
    if abs(np.dot(estimate.normal, normal)) < .75:
        reason = "Estimated edge is poorly aligned with the candidate."
    elif np.linalg.norm(np.asarray(estimate.pixel)-origin) > settings.max_displacement_px:
        reason = "Estimated displacement exceeds the configured native pixel limit."
    elif estimate.contrast < settings.min_contrast:
        reason = "Insufficient native contrast."
    elif estimate.residual > MAX_RESIDUAL*estimate.contrast:
        reason = "Local edge model does not explain the native pixels."
    return replace(estimate, reason=reason)


def fuse(first, second, settings, to_ground):
    if first.pixel is None or second.pixel is None:
        return None, None, None, "Both algorithms need resolved native evidence."
    pixels = np.asarray([first.pixel, second.pixel])
    distance_px = float(np.linalg.norm(np.diff(pixels, axis=0)))
    distance_m = float(np.linalg.norm(np.diff(to_ground(pixels), axis=0)))
    if not (first.valid and second.valid):
        return None, distance_px, distance_m, "One or both native estimates failed validation."
    if distance_px > settings.disagreement_px or abs(np.dot(first.normal, second.normal)) < .85:
        return None, distance_px, distance_m, "Zernike and PAE disagree on native position or orientation."
    selected = first
    if settings.mode == "adaptive" and (second.curvature_per_px is not None or
            second.residual/second.contrast < .75*first.residual/first.contrast):
        selected = second
    return selected, distance_px, distance_m, None


def estimate_native(lab, valid, origin, normal, settings, to_ground, *, allow_curve=False):
    names = ("zernike", "pae") if settings.mode in {"hybrid", "adaptive"} else (settings.mode,)
    patch = neighborhood(lab, valid, origin, normal)
    estimates = []
    for name in names:
        if patch is None:
            result = Estimate(name, reason="Native neighborhood intersects NoData or the patch boundary.")
        else:
            center, values = patch
            result = (zernike(center, values, origin, normal) if name == "zernike" else
                      partial_area(center, values, origin, normal, allow_curve=allow_curve))
        estimates.append(validate(result, origin, normal, settings))
    if len(estimates) == 2:
        selected, dp, dm, reason = fuse(*estimates, settings, to_ground)
    else:
        selected = estimates[0] if estimates[0].valid else None
        dp, dm, reason = None, None, estimates[0].reason
    return selected, {"estimates": [{**asdict(item), "valid": item.valid} for item in estimates],
                      "disagreement_px": dp, "disagreement_m": dm, "reason": reason,
                      "selected_method": selected.method if selected else None}
