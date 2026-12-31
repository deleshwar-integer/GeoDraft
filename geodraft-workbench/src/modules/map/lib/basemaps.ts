export type BasemapId = 'cad' | 'street' | 'satellite' | 'google';

export interface Basemap {
  id: BasemapId;
  label: string;
  /** Null for no pictures: only the drawing area with its X and Y grid. */
  url: string | null;
  attribution: string;
  maxZoom: number;
  maxNativeZoom: number;
}

/**
 * Set VITE_SATELLITE_TILE_URL (and VITE_SATELLITE_ATTRIBUTION) to use another licensed imagery provider.
 * The default is Esri World Imagery; check its terms before production use.
 */
export const BASEMAPS: Record<BasemapId, Basemap> = {
  cad: { id: 'cad', label: 'XY grid', url: null, attribution: '', maxZoom: 24, maxNativeZoom: 24 },
  street: {
    id: 'street',
    label: 'Street',
    // Fetched and cached by the engine through the workbench API: OpenStreetMap refuses viewers that send no Referer.
    url: '/api/osm-tiles/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap contributors',
    maxZoom: 24,
    maxNativeZoom: 19,
  },
  satellite: {
    id: 'satellite',
    label: 'Satellite',
    url: import.meta.env.VITE_SATELLITE_TILE_URL
      || 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: import.meta.env.VITE_SATELLITE_ATTRIBUTION
      || 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics, and the GIS User Community',
    maxZoom: 24,
    maxNativeZoom: 19,
  },
  // Fetched through the workbench's own API, which holds the Google key, so the toolbar offers it only once that API says it is set up.
  google: {
    id: 'google',
    label: 'Google Satellite',
    url: '/api/google-satellite/tiles/{z}/{x}/{y}',
    // Google's required credit line is added by watchGoogleCredit, from what the map shows.
    attribution: '',
    maxZoom: 24,
    maxNativeZoom: 20,
  },
};

export const isBasemap = (id: string): id is BasemapId => Object.hasOwn(BASEMAPS, id);
