"""Connection handling for public parcel services: IPv4 retry, clear messages and technical detail."""
from types import SimpleNamespace

import geopandas as gpd
import pytest
import requests
from shapely.geometry import box

from engine.sources.parcels import arcgis, service
from engine.sources.parcels.arcgis import ParcelError

URL = "https://parcels.example.gov/MapServer/0"


def reply(status=200, body=None):
    def parse():
        if body is None:
            raise ValueError("not json")
        return body
    return SimpleNamespace(status_code=status, json=parse, headers={"Content-Type": "text/html"}, content=b"<html>")


@pytest.fixture
def network(monkeypatch):
    """Script the outcome of each route and record which were used."""
    state = SimpleNamespace(default=reply(body={"ok": 1}), ipv4=reply(body={"ok": 4}), calls=[], ipv6=True)

    def send(url, params, *, post=False, ipv4=False):
        state.calls.append("ipv4" if ipv4 else "default")
        outcome = state.ipv4 if ipv4 else state.default
        if isinstance(outcome, Exception):
            raise outcome
        return outcome
    monkeypatch.setattr(arcgis, "send", send)
    monkeypatch.setattr(arcgis, "has_ipv6", lambda host: state.ipv6)
    monkeypatch.setattr(arcgis, "_ipv4_hosts", set())
    return state


def test_stalled_default_route_retries_over_ipv4_and_is_remembered(network):
    network.default = requests.ReadTimeout("secret")
    notes = []
    assert arcgis.request_json(URL, {}, step="parcel ID search", notify=lambda *note: notes.append(note)) == {"ok": 4}
    assert network.calls == ["default", "ipv4"]
    assert "timed out. Retrying over IPv4" in notes[0][0] and notes[0][1] == "warning"
    assert "Connected to parcels.example.gov over IPv4" in notes[1][0]
    assert arcgis.request_json(URL, {}) == {"ok": 4}
    assert network.calls == ["default", "ipv4", "ipv4"]


def test_healthy_default_route_does_not_retry(network):
    assert arcgis.request_json(URL, {}) == {"ok": 1}
    assert network.calls == ["default"]


def test_both_routes_timing_out_names_host_step_and_attempts(network):
    network.default = network.ipv4 = requests.ConnectTimeout("secret")
    with pytest.raises(ParcelError, match="parcels.example.gov: timed out during parcel ID search") as error:
        arcgis.request_json(URL, {}, step="parcel ID search")
    detail = "\n".join(error.value.detail)
    assert "Step: parcel ID search" in detail and "Attempt 1" in detail and "Attempt 2, IPv4 only" in detail
    assert "secret" not in str(error.value) + detail


def test_server_without_ipv6_is_not_retried(network):
    network.ipv6 = False
    network.default = requests.ConnectTimeout()
    with pytest.raises(ParcelError, match="timed out"):
        arcgis.request_json(URL, {})
    assert network.calls == ["default"]


def test_http_error_and_invalid_json_have_distinct_messages_and_no_retry(network):
    network.default = reply(503)
    with pytest.raises(ParcelError, match="HTTP 503"):
        arcgis.request_json(URL, {})
    network.default = reply()
    with pytest.raises(ParcelError, match="not with valid JSON") as error:
        arcgis.request_json(URL, {})
    assert "text/html, 6 bytes" in error.value.detail[-1]
    assert network.calls == ["default", "default"]


def test_ipv4_route_only_opens_ipv4_sockets():
    """A local IPv4 server answers through the real adapter; the IPv6 loopback must be refused."""
    from http.server import BaseHTTPRequestHandler, HTTPServer
    from threading import Thread

    class Reply(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.end_headers()

        def log_message(self, *args):
            pass
    adapter_hosts = []
    server = HTTPServer(("127.0.0.1", 0), Reply)
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        original = requests.Session.mount

        def mount(self, prefix, adapter):
            original(self, prefix, adapter)
            if prefix == "https://" and adapter.poolmanager.connection_pool_kw.get("source_address"):
                adapter_hosts.append(prefix)
                original(self, "http://", adapter)  # exercise the same adapter without needing a certificate
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(requests.Session, "mount", mount)
            assert arcgis.send(f"http://127.0.0.1:{server.server_port}/", {}, ipv4=True).status_code == 200
            with pytest.raises(requests.ConnectionError):
                arcgis.send(f"http://[::1]:{server.server_port}/", {}, ipv4=True)
        assert adapter_hosts
    finally:
        server.shutdown()
        server.server_close()


def test_failure_detail_reaches_events_and_final_message(monkeypatch, network, tmp_path):
    network.default = network.ipv4 = requests.ReadTimeout()
    area = box(-87.92, 42.42, -87.90, 42.44)
    monkeypatch.setattr(service, "counties_for", lambda area, **kwargs: [
        {"geoid": "17097", "state": "17", "name": "Lake County", "area": area}])
    _, report = service.collect_parcels(gpd.GeoDataFrame(geometry=[area], crs=4326),
                                        {"enabled": True, "mode": "public"}, cache_dir=tmp_path)
    failures = [event for event in report["events"] if event["status"] == "error"]
    assert failures and all(any(line.startswith("Attempt 2") for line in event["detail"]) for event in failures)
    assert any("Retrying over IPv4" in event["message"] for event in report["events"])
    assert any("timed out during reading service information" in issue for issue in report["issues"])
