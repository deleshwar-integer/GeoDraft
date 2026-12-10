"""The review map's click-to-measure and Street View tools, and its satellite default."""
import re
import shutil
import subprocess

import pytest

from engine.visualization.preview import render_preview

EMPTY = {"type": "FeatureCollection", "features": []}
BOUNDARY = {"type": "FeatureCollection", "features": [{
    "type": "Feature", "properties": {},
    "geometry": {"type": "Polygon", "coordinates": [[[-87.91, 42.42], [-87.90, 42.42], [-87.90, 42.43],
                                                      [-87.91, 42.43], [-87.91, 42.42]]]}}]}
BOUNDS = (-87.91, 42.42, -87.90, 42.43)
ENDPOINT = "/api/google-satellite/capability"


@pytest.fixture(scope="module")
def preview():
    return render_preview(BOUNDS, BOUNDARY, EMPTY, EMPTY, google_satellite_endpoint=ENDPOINT)


def test_map_offers_measure_and_one_click_street_view(preview):
    assert "Measure distance" in preview and "Street View" in preview
    assert "map_action" in preview and "pano" in preview
    # the old two-step picker is gone; clicking a point now opens Street View directly
    assert "Pick Street View point" not in preview


def test_street_view_opens_inside_the_map_not_in_a_new_tab(preview):
    assert "map-tools-viewer" in preview and "output: \"svembed\"" in preview
    assert "createElement(\"iframe\")" in preview
    # nothing opens a browser tab by itself; Google Maps in a tab stays a link the user can choose
    assert "opener.click()" not in preview and "window.open" not in preview
    assert "Open in Google Maps" in preview
    assert "map.openStreetView" in preview
    # it fills the map view by default, can shrink to a corner, and Measure moves it to the corner
    assert "let fullView = true" in preview and "Back to map" in preview
    assert "if (measuring && fullView" in preview
    # in full view the map's own controls and both legends step aside, so it reads as the map view itself
    assert "street-view-full" in preview and preview.count("map-overlay-legend") >= 2
    assert "Fit DA" in preview
    # the measurement reports metres and US survey feet, plus area once a polygon exists
    assert "ftUS" in preview and "Area if closed" in preview


def test_yellow_person_can_be_dragged_onto_the_map_for_street_view(preview):
    # the Google Maps gesture: drag the yellow person from the corner and drop it where Street View is wanted
    assert "map-tools-pegman" in preview and 'position: "bottomright"' in preview
    assert "pointerdown" in preview and "pointermove" in preview and "pointerup" in preview
    assert "setPointerCapture" in preview and "containerPointToLatLng" in preview
    # a drop opens the same in-map Street View; a plain click or Enter still picks a place
    assert "openStreetView(map.wrapLatLng(map.containerPointToLatLng([target.x, target.y])))" in preview
    assert "event.detail === 0" in preview
    # without a Google key it works on the basic Street View and opens no tab; the API is only loaded with a key
    assert "const googleKey = null;" in preview and "window.open" not in preview


def test_google_street_view_comes_from_the_maps_javascript_api_when_a_key_is_given():
    page = render_preview(BOUNDS, BOUNDARY, EMPTY, EMPTY, google_satellite_endpoint=ENDPOINT,
                          google_maps_js_key="AIzaSyFAKE-KEY-FOR-TESTS-ONLY-000000")
    assert 'const googleKey = "AIzaSyFAKE-KEY-FOR-TESTS-ONLY-000000";' in page
    assert "maps.googleapis.com/maps/api/js" in page
    # Google's own yellow person, the blue coverage lines and the panorama, all inside this map
    assert "streetViewControl: true" in page and "StreetViewCoverageLayer" in page
    assert "getPanorama" in page and "getStreetView()" in page
    # it opens as soon as the yellow person is picked up, and a drop asks Google for the nearest panorama
    assert "showGoogle()" in page and "openGoogleAtPixel(target.x, target.y)" in page
    # if Google refuses the key or cannot load, the basic Street View takes over
    assert "gm_authFailure" in page and "failGoogle" in page and "googleUsable()" in page
    assert "window.open" not in page and "opener.click()" not in page
    # the key is only in the page when one is given, never when a preview is saved without it
    assert "const googleKey = null;" in render_preview(BOUNDS, BOUNDARY, EMPTY, EMPTY)


def test_satellite_is_the_default_view_with_street_map_as_fallback(preview):
    assert "aerial-review-basemap" in preview and ENDPOINT in preview
    assert "map.whenReady" in preview
    assert 'name === "Satellite"' in preview            # the configured imagery is the fallback to Google
    assert "Google Satellite" in preview


def test_template_leaves_no_unrendered_markers(preview):
    assert not re.findall(r"\{\{|\{%", preview)


@pytest.mark.skipif(shutil.which("node") is None, reason="Node.js is needed to syntax-check the map scripts")
def test_inline_scripts_are_valid_javascript(preview, tmp_path):
    scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>", preview, re.S)
    assert scripts
    for index, code in enumerate(scripts):
        target = tmp_path / f"inline_{index}.js"
        target.write_text(code, encoding="utf-8")
        result = subprocess.run(["node", "--check", str(target)], capture_output=True, text=True, timeout=60)
        assert result.returncode == 0, result.stderr
