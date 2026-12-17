"""Paths and limits shared by the workbench server.

Routes read these as ``config.RUNS`` (never ``from app.config import RUNS``) so a test can redirect a run folder.
"""
from engine.common.paths import PROJECT_ROOT as ROOT

WEB = ROOT / "web"
RUNS = ROOT / "output" / "web_runs"
PLAT_RUNS = ROOT / "output" / "plat_web_runs"
REFERENCE_RUNS = ROOT / "output" / "imagery_reference_runs"
CURVE_RUNS = ROOT / "output" / "curve_refinement_runs"
ARTIFACTS = {
    "parcels.geojson", "cad_autocad.zip", "da_drafting.dxf", "preview.html", "review_points.geojson",
}
MAX_REQUEST = 8 * 1024 * 1024
MAX_CONVERSIONS = 16
