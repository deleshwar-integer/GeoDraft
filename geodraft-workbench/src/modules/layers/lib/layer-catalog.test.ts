import { describe, expect, it } from 'vitest';
import { featureLabel, featureStyle, isDefaultLayer, isVisibleLayer, layerStyle } from './layer-catalog';

describe('layerStyle', () => {
  it('gives each engine layer the colour the old test page used', () => {
    expect(layerStyle('road_nodes').color).toBe('#126c54');
    expect(layerStyle('intersections')).toMatchObject({ color: '#7625a6', radius: 5 });
    expect(layerStyle('fiber_alignments')).toMatchObject({ color: '#b82773', dashArray: '7 5' });
    expect(layerStyle('plat_row_edges').color).toBe('#b64b17');
  });

  it('draws drafting points as yellow dots with a dark outline so they show on satellite imagery', () => {
    expect(layerStyle('drafting_points')).toMatchObject({ fillColor: '#ffdf44', color: '#72570a', fillOpacity: 1 });
  });

  it('falls back for a layer it does not know', () => {
    expect(layerStyle('something_new').color).toBe('#94a3b8');
  });
});

describe('featureStyle', () => {
  it('colours each plat width line by the edge it measures', () => {
    expect(featureStyle('plat_width_dimensions', { edge_type: 'ROW' }).color).toBe('#b64b17');
    expect(featureStyle('plat_width_dimensions', { edge_type: 'BOC' }).color).toBe('#007d91');
    expect(featureStyle('plat_width_dimensions', { edge_type: 'EOC' }).color).toBe('#7e35bd');
    expect(featureStyle('plat_width_dimensions', { edge_type: 'other' })).toEqual(layerStyle('plat_width_dimensions'));
  });

  it('dashes a plat edge the engine only placed as a preview', () => {
    expect(featureStyle('plat_boc_edges', { position_status: 'auto_preview' }).dashArray).toBe('7 5');
    expect(featureStyle('plat_boc_edges', { position_status: 'confirmed' }).dashArray).toBeUndefined();
    expect(featureStyle('plat_boc_edges', undefined)).toEqual(layerStyle('plat_boc_edges'));
  });

  it('leaves the layers outside the plat survey alone', () => {
    expect(featureStyle('road_left_edges', { position_status: 'auto_preview' })).toEqual(layerStyle('road_left_edges'));
  });
});

describe('isDefaultLayer', () => {
  it('opens a run with the plat survey on and the heavy or noisy layers off', () => {
    for (const name of ['boundary.geojson', 'plat_row_edges.geojson', 'plat_boc_edges.geojson', 'plat_boc_centerlines.geojson', 'road_centerlines.geojson']) {
      expect(isDefaultLayer(name)).toBe(true);
    }
    for (const name of ['plat_field_points.geojson', 'plat_width_dimensions.geojson', 'drafting_points.geojson', 'road_nodes.geojson', 'intersections.geojson', 'roads.geojson', 'plat_arc_endpoints.geojson']) {
      expect(isDefaultLayer(name)).toBe(false);
    }
  });
});

describe('featureLabel', () => {
  it('labels a plat width line with the width as the engineer entered it', () => {
    expect(featureLabel('plat_width_dimensions', { edge_type: 'ROW', width: 60, input_unit: 'us-ft', width_m: 18.288 })).toBe('ROW 60 ftUS');
    expect(featureLabel('plat_width_dimensions', { edge_type: 'BOC', width: 26.5, input_unit: 'ft' })).toBe('BOC 26.5 ft');
  });

  it('falls back to metres when the entered unit is not known', () => {
    expect(featureLabel('plat_width_dimensions', { edge_type: 'EOC', width: 9, input_unit: 'cubit', width_m: 4.123 })).toBe('EOC 4.12 m');
    expect(featureLabel('plat_width_dimensions', { edge_type: 'EOC' })).toBe('EOC');
    expect(featureLabel('plat_width_dimensions', {})).toBeNull();
  });

  it('labels a road dimension with its width and length', () => {
    expect(featureLabel('road_dimensions', { width_m: 5.5, width_ft: 18.04, length_m: 61.322 })).toBe('Width 5.5 m (18 ft) · 61.3 m long');
  });

  it('says so when a road has no width', () => {
    expect(featureLabel('road_dimensions', { width_m: null, length_m: 40 })).toBe('Width unavailable · 40 m long');
  });

  it('adds no label to the other layers', () => {
    expect(featureLabel('road_left_edges', { width_m: 5 })).toBeNull();
  });
});


it('keeps original parcel comparison off by default and visually distinct', () => {
  expect(isDefaultLayer('parcel_original.geojson')).toBe(false);
  expect(isDefaultLayer('parcels.geojson')).toBe(true);
  expect(layerStyle('parcel_original').color).not.toBe(layerStyle('parcels').color);
  expect(layerStyle('parcel_original').dashArray).toBe('7 5');
});

describe('isVisibleLayer', () => {
  it('lists only the DA, parcels, and the BOC, EOP and ROW edges with their measurements', () => {
    for (const name of ['boundary.geojson', 'parcels.geojson', 'parcel_original.geojson', 'plat_boc_edges.geojson', 'plat_eoc_edges.geojson', 'plat_row_edges.geojson', 'plat_boc_centerlines.geojson', 'plat_width_dimensions.geojson']) {
      expect(isVisibleLayer(name)).toBe(true);
    }
    for (const name of ['road_centerlines.geojson', 'roads.geojson', 'plat_field_points.geojson', 'drafting_points.geojson', 'road_nodes.geojson']) {
      expect(isVisibleLayer(name)).toBe(false);
    }
  });
});
