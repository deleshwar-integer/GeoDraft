import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Layers, ListChecks, Maximize, Minimize, Ruler, Scan, type LucideIcon } from 'lucide-react';
import { Button } from '../../../../shared/ui';
import type { Bounds, LngLat } from '../../../../shared/types/geo';
import { useGoogleAvailable } from '../../hooks/useGoogleAvailable';
import { BASEMAPS, type BasemapId } from '../../lib/basemaps';
import { nextOpenCard, type MapCardId } from '../../lib/open-card';
import { useMap } from '../../state/MapContext';
import { MapCard } from '../MapCard';
import { CoordinateSearch } from './CoordinateSearch';
import { DistanceRuler } from './DistanceRuler';
import { SearchPin } from './SearchPin';

export interface ToolbarCard {
  id: MapCardId;
  /** The name of the card. */
  name: string;
  /** What the button shows. The name when it is left out. */
  label?: string;
  icon: LucideIcon;
  /** The card opens when this grows. */
  requests: number;
  content(close: () => void): ReactNode;
}

interface MapToolbarProps {
  basemap: BasemapId;
  onBasemapChange(basemap: BasemapId): void;
  expanded: boolean;
  onToggleExpanded(): void;
  /** Area the Fit button zooms to, usually the project boundary. */
  fitBounds: Bounds | null;
  /** What the Layers card shows. Without it the toolbar has no Layers button. */
  layers?: ReactNode;
  /** The cards before Layers, from left to right. */
  cards?: readonly ToolbarCard[];
  measurementRoadPaths?: readonly LngLat[][];
}

/** A coordinate search always shows at least this close, so the pin lands among streets and not on a country. */
const SEARCH_ZOOM = 18;

export function MapToolbar({ basemap, onBasemapChange, expanded, onToggleExpanded, fitBounds, layers, cards = [], measurementRoadPaths = [] }: MapToolbarProps) {
  const map = useMap();
  // One card open at a time: opening Layers closes Map options and the other way round. The ref holds the same
  // value as the state so a card closing can tell, before React has rendered, whether another card took over.
  const [openCard, setOpenCard] = useState<MapCardId | null>(null);
  const openRef = useRef<MapCardId | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const [pin, setPin] = useState<LngLat | null>(null);
  const optionsOpen = openCard === 'options';
  const googleAvailable = useGoogleAvailable(optionsOpen);
  // Every basemap but the one on show; Google only once the engine has a key for it.
  const otherBasemaps = Object.values(BASEMAPS).filter(({ id }) => id !== basemap && (id !== 'google' || googleAvailable));
  const showCard = (next: MapCardId | null) => { openRef.current = next; setOpenCard(next); };
  const closeCard = () => showCard(null);
  const answered = useRef(new Map<MapCardId, number>());
  useEffect(() => {
    for (const { id, requests } of cards) {
      // Requests from before the card was there are over.
      if (requests > (answered.current.get(id) ?? requests)) showCard(id);
      answered.current.set(id, requests);
    }
  }, [cards]);
  const changeOpen = (id: MapCardId) => (open: boolean) => showCard(nextOpenCard(openRef.current, id, open));
  // A card that closes hands focus back to its button, which would pull focus off the card that just opened.
  const keepFocusOnOpenCard = (event: Event) => { if (openRef.current) event.preventDefault(); };

  function fit() {
    if (!fitBounds) return;
    const [west, south, east, north] = fitBounds;
    map.fitBounds([[south, west], [north, east]], { padding: [24, 24], maxZoom: 19 });
  }

  function goTo(point: LngLat) {
    setPin(point);
    closeCard();
    map.flyTo([point[1], point[0]], Math.max(map.getZoom(), SEARCH_ZOOM), { duration: 0.8 });
  }

  // Two columns: the menu is a small grid, not a tall list, so it keeps clear of the map.
  const gridClass = 'grid grid-cols-2 gap-1.5 border-t border-edge pt-2';
  const itemClass = 'min-w-0 justify-start gap-1 px-1.5';

  return <>
    <div className="absolute right-3 top-3 z-[1000] flex max-w-[calc(100%-9rem)] flex-wrap items-start justify-end gap-1.5">
      {cards.map(({ id, name, label = name, icon: Icon, content }) => <MapCard key={id} open={openCard === id} onOpenChange={changeOpen(id)}
        label={<span className="max-w-32 truncate">{label}</span>} icon={<Icon size={11} aria-hidden="true" />} buttonLabel={label.startsWith(name) ? label : `${name}, open: ${label}`}
        cardLabel={name} className="grid w-[21rem] gap-2" onCloseAutoFocus={keepFocusOnOpenCard}>
        {content(closeCard)}
      </MapCard>)}
      {layers && <MapCard open={openCard === 'layers'} onOpenChange={changeOpen('layers')}
        label="Layers" icon={<ListChecks size={11} aria-hidden="true" />} cardLabel="Layers" className="grid w-[11.5rem] gap-1"
        onCloseAutoFocus={keepFocusOnOpenCard}>
        {layers}
      </MapCard>}
      <MapCard open={optionsOpen} onOpenChange={changeOpen('options')}
        label={BASEMAPS[basemap].label} icon={<Layers size={11} aria-hidden="true" />}
        buttonLabel={`Map options, current basemap: ${BASEMAPS[basemap].label}`} cardLabel="Map options" className="grid w-[14rem] gap-2"
        onCloseAutoFocus={keepFocusOnOpenCard}>
        <CoordinateSearch hasPin={pin !== null} onFound={goTo} onClear={() => setPin(null)} />
        <div role="group" aria-label="Basemap" className={gridClass}>
          {otherBasemaps.map(({ id, label }) =>
            <Button key={id} variant="secondary" size="sm"
              className={`${itemClass} ${otherBasemaps.length === 1 ? 'col-span-2' : ''}`}
              onClick={() => { onBasemapChange(id); closeCard(); }}>
              <Layers size={11} className="shrink-0" aria-hidden="true" /> <span className="truncate">{label}</span>
            </Button>)}
        </div>
        <div role="group" aria-label="Map view" className={gridClass}>
          <Button variant="ghost" size="sm" className={itemClass} disabled={!fitBounds}
            title="Zoom to the project boundary" onClick={() => { fit(); closeCard(); }}>
            <Scan size={11} className="shrink-0" aria-hidden="true" /> <span className="truncate">Fit DA</span>
          </Button>
          <Button variant="ghost" size="sm" className={itemClass} onClick={() => { onToggleExpanded(); closeCard(); }}>
            {expanded ? <Minimize size={11} className="shrink-0" aria-hidden="true" /> : <Maximize size={11} className="shrink-0" aria-hidden="true" />}
            <span className="truncate">{expanded ? 'Exit full map' : 'Full map'}</span>
          </Button>
          <Button variant="ghost" size="sm" className={`${itemClass} col-span-2`}
            onClick={() => { setMeasuring(true); closeCard(); }}>
            <Ruler size={11} className="shrink-0" aria-hidden="true" /> Measure distance
          </Button>
        </div>
      </MapCard>
    </div>
    {pin && <SearchPin point={pin} />}
    {measuring && <DistanceRuler roadPaths={measurementRoadPaths} onClose={() => setMeasuring(false)} />}
  </>;
}
