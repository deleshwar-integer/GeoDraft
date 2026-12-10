"""Shared movement, width, and network checks for Stage 2 BOC profiles."""
from math import isfinite

from engine.imagery_reference.network_analysis import validate_trial_network
from engine.imagery_reference.optimizer import MAX_CORRECTION_JUMP_M, MAX_CORRECTION_RATE


def profile_failures(profile):
    failures = []
    stations = profile.get("stations", ())
    if (profile.get("validation_status") != "geometry_checked"
            or not isfinite(profile.get("maximum_width_error_m", float("inf")))
            or profile["maximum_width_error_m"] > .001):
        failures.append("invalid_fixed_width_geometry")
    if len(stations) < 7:
        failures.append("insufficient_stations")
        return failures
    previous = None
    limit = 1.0 if profile.get("recommended_action") == "review_trial" else 3.5
    for station in stations:
        distance = station.get("station_m", float("nan"))
        offset = station.get("lateral_displacement_m", float("nan"))
        if not isfinite(distance) or not isfinite(offset) or abs(offset) > limit + 1e-6:
            failures.append("invalid_station_or_movement")
            break
        if previous:
            step = distance - previous[0]
            if step <= 0 or abs(offset - previous[1]) > min(MAX_CORRECTION_JUMP_M, MAX_CORRECTION_RATE * step) + .002:
                failures.append("correction_jump")
                break
        previous = distance, offset
    return failures


def shared_profile_checks(data, profiles):
    network = validate_trial_network(data, data["crs"], profiles)
    return {profile["segment_id"]: {"geometry": profile_failures(profile),
                                    "network": network[profile["segment_id"]]}
            for profile in profiles}
