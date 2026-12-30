# Parcel boundaries from multiple sources

In the Workbench extraction panel, select **Include parcel boundaries**. **Automatic** selects a registered statewide service first, then registered county services for each intersecting county. Regrid is called only when **Allow Regrid fallback** is selected or the explicit **Regrid API** mode is chosen. Both Stage 1 road sources save the selected parcel evidence in `parcels.geojson`, the map, and CAD. Public GIS requires no Regrid key. Nothing is fetched when the parcel checkbox is off.

**Show parcels on map** previews parcel outlines without extracting roads. It uses the drawn DA, or a 50?5000 metre radius around a base point when there is no DA. Preview does not create a saved engineering run or alter an existing saved run. Start Stage 1 to include parcels in saved CAD exports. Uploaded WGS84 GeoJSON FeatureCollections are another source (up to 5 MiB); reproject GeoPackages/Shapefiles to WGS84 GeoJSON in GIS software before uploading.

## Coverage and evidence

This is a US-wide location resolver, not a claim of free nationwide parcel coverage. The initial registry includes public statewide services for Wisconsin, North Carolina, Vermont, Montana, New Jersey and participating New York counties, plus Lake County, Illinois. Further successfully verified services are listed in `engine/sources/parcels/registry.json`. Unsupported areas are reported by county; users can upload parcel GeoJSON or explicitly allow Regrid. Publicly reachable services may still be unavailable, incomplete, or subject to publisher terms. County lookup uses the Census TIGERweb county polygons; it does not infer tax parcels from imagery or road lines.

For each county, the engine uses one successful source to avoid drawing conflicting overlapping datasets. Cross-county duplicates from the same provider are removed. It queries stable object IDs, then fetches geometry in batches respecting source limits. The default overall parcel limit is 2000, configurable through `engineering.parcels.record_limit` (1?10000). Missing batches, limits, or unresolved counties produce a partial/unavailable result, never a complete result. A successful query describes returned publisher data, not a guarantee that every legal parcel exists in the publisher dataset.

Original source polygon outlines are retained as acquisition evidence. Map and CAD display uses only the original parcel edge segments inside the DA. Each feature has a parcel identifier, source, publisher attribution and provenance where available. Dataset service-edit dates are reported separately from retrieval dates; neither proves a parcel was surveyed recently. These are GIS/tax mapping references, not legal survey boundaries.

Exact successful public queries are cached locally in `cache/parcels` for 24 hours. Empty, failed and partial queries are not cached. A new provider configuration invalidates the corresponding cache key. Saved-run regeneration reuses its saved parcel evidence without querying a source again. Regrid fallback is not cached by this public cache.

## CLI and source maintenance

Example engineering options:

```json
{"parcels":{"enabled":true,"mode":"auto","allow_regrid":false,"record_limit":2000}}
```

Use `mode: public` to forbid paid fallback, `mode: regrid` to use Regrid directly, or `mode: upload` with a WGS84 GeoJSON `upload` document. Legacy `regrid_parcels: true` remains supported for existing CLI integrations when the new `parcels` object is absent.

To add a public ArcGIS source, register its county FIPS or state FIPS, HTTPS polygon layer URL, parcel ID/address fields, publisher and source documentation. Verify publisher terms and test a small geometry query before enabling it. The browser cannot supply arbitrary service URLs or local file paths. Run `python -m engine.sources.parcels.health` to check endpoint availability without downloading parcel records. This check can be used by an operator's scheduler; no recurring job is installed automatically.

## Verified live results

On 2026-12-15, the public adapter returned 244 outlines for the project boundary from run `33c903c9304448259de34d2c664795c0` using the Lake County hosted open-data service. Small sample queries also returned 23 outlines in Wake County, North Carolina and 25 in Dane County, Wisconsin (the latter query was intentionally capped and reported partial). These tests do not imply all registry sources or counties are continuously available.

## Live parcel source activity

The extraction panel shows a timestamped **Parcel source log** while a preview or Stage 1 runs. Entries identify the county and publisher/service link, connection and download steps, cached results, unavailable or empty sources, fallback decisions and final outline count. No registered public coverage and disabled Regrid fallback are explicitly reported. The most recent 200 events remain visible after completion and are saved in the run report for reopening. Legacy saved runs show a source summary when detailed events were not recorded. Preview jobs are polled in the background and expire after 30 minutes; a server restart also expires them. At most two preview jobs can run simultaneously.

## DA clipping

Map and CAD parcel lines are now the original parcel edges intersected with the DA. Crossing segments stop at the DA; artificial closure lines along the DA are not drawn as parcel boundaries. Original acquired polygons remain in `parcel_source.geojson` for audit and regeneration. The acquisition cache retains original polygons. Parcels enclosing the whole DA may have no original edge inside the DA and therefore produce no visible line.

## Property addresses and house numbers

Regrid `address` is the primary property/site street address and `saddno` is its address number. `parcelnumb` is the assessor/tax parcel identifier, not a house number. Public GIS sources use registered site-address mappings; owner mailing addresses are not substituted. Some parcels have no assigned street address, and one parcel can have multiple buildings or addresses. This integration shows the available primary site address, not a complete list of secondary unit addresses.

Available house numbers appear on the map at zoom 17 and above, anchored inside the intersection of the parcel and DA. Click a parcel edge or number to see the property address, house number, parcel/tax ID and source. Missing values show as unavailable in the detail popup; no address number is invented from a parcel ID. The source log reports address and house-number coverage. Stage 1 saves these fields in GeoJSON and writes house-number TEXT entities on `PARCEL_ADDRESS_LABELS` in CAD. They are 5 m (16.4 ft) high, and smaller where the parcel is too narrow for that. Refresh parcel acquisition to enrich older runs that were saved without addresses.

## Mandatory UI extraction and frontage review

New UI extractions always request parcels, trying Regrid first and public GIS if Regrid cannot resolve the area. Preview source controls apply to preview only. Original acquired polygons and clipped original edges remain in parcel_source.geojson and parcel_original.geojson. Stage 1 constructs a separate ROW-aligned drawing where parcel edges are within 2 m and within 15 degrees of an existing plat ROW. Matched frontage is replaced by the corresponding ROW segment with short end connections. Long detours and ambiguous matches are rejected. Missing ROW retains the original parcel lines and records a review reason. ROW, road geometry, survey dimensions and source measurement values are never modified. Aligned CAD geometry is named PARCEL_ROW_REVIEW. It is drafting evidence for review, not a surveyed ownership boundary or proof of construction permission. Road geometry is not automatically shifted by this feature.

### No-parcel fallback

Parcel acquisition is a mandatory attempt for new UI extraction, not a requirement that a provider return data. If Regrid and public GIS are empty or unavailable, Stage 1 continues with the normal existing ROW/BOC/EOC and measurement placement. Parcel frontage alignment is explicitly skipped. The log and report identify normal_drawing_fallback and normal_without_parcels. No random offsets or replacement boundaries are generated.

### Frontage suppression update

The derived parcel drawing no longer copies ROW into the parcel layer. It removes road-facing source boundary segments and small connecting frontage stubs, and trims side edges at ROW where they extend toward the road. Original polygons and road centreline visibility distinguish frontage from side/rear boundaries; the road-facing search is bounded to 50 m from ROW. Without that context, only the existing close parallel match is suppressed. Original parcel reference geometry, ROW/BOC/EOC and measurement inputs remain unchanged. No-parcel/no-ROW behavior is unchanged. Regenerate Stage 1 for the updated derived drawing.

### Compare original and cleaned frontage

Layers includes **Original parcel lines - before ROW cleanup**, disabled by default and shown as dashed magenta when enabled. This is a read-only comparison layer, clipped to the DA from preserved original polygons. **Parcel lines - after ROW cleanup** remains the cleaned display. Toggle the original reference while keeping ROW on to assess the cleanup. Older runs with preserved source evidence also expose this reference without new extraction. Toggling visibility changes no geometry, measurements or CAD exports.
