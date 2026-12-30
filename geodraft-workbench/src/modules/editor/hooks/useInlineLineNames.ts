import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { layerStyle } from '../../layers';
import { inlineNames, labelsInBox, LINE_NAMES } from '../../layers/lib/inline-line-names';
import { useEditor } from '../state/EditorProvider';
import '../../layers/styles/inline-line-names.css';

/** How far past the screen names are still placed, as a fraction of the screen, so a short pan shows no gap. */
const VIEW_PAD = 0.25;

/**
 * ROW, BOC and EOP names written in the gaps of their lines. They are placed once per frame after the view settles,
 * and only for the lines on or near the screen, so the work follows what is visible rather than the whole DA.
 */
export function useInlineLineNames(visible: ReadonlySet<string>) {
  const map = useMap();
  const { state: { doc } } = useEditor();
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    // Geographic bounds once per change of the lines, so each view only projects the lines it can see.
    const named = doc.order.map(id => doc.lines[id])
      .filter(line => LINE_NAMES[line.layer] && visible.has(line.layer) && line.points.length > 1)
      .map(line => ({ line, name: LINE_NAMES[line.layer], color: layerStyle(line.layer).color,
        bounds: L.latLngBounds(line.points.map(([lon, lat]) => L.latLng(lat, lon))) }));
    let frame = 0;
    const render = () => {
      frame = 0;
      group.clearLayers();
      if (map.getZoom() < 16) return;
      const view = map.getBounds().pad(VIEW_PAD), size = map.getSize();
      const low = map.containerPointToLayerPoint([-size.x * VIEW_PAD, -size.y * VIEW_PAD]);
      const high = map.containerPointToLayerPoint([size.x * (1 + VIEW_PAD), size.y * (1 + VIEW_PAD)]);
      const box = { minX: low.x, minY: low.y, maxX: high.x, maxY: high.y };
      for (const { line, name, color, bounds } of named) {
        if (!view.intersects(bounds)) continue;
        // The whole line is measured so each name stays centred in the gap its dash pattern leaves.
        const points = line.points.map(([lon, lat]) => {
          const p = map.latLngToLayerPoint([lat, lon]);
          return [p.x, p.y] as const;
        });
        for (const label of labelsInBox(inlineNames(points).labels, box)) {
          const span = document.createElement('span');
          span.className = 'inline-survey-name';
          span.textContent = name;
          span.style.color = color;
          span.style.transform = `translate(-50%, -50%) rotate(${label.angle}deg)`;
          L.marker(map.layerPointToLatLng([label.x, label.y]), {
            icon: L.divIcon({ html: span.outerHTML, className: 'inline-survey-icon', iconSize: [0, 0] }),
            interactive: false, keyboard: false,
          }).addTo(group);
        }
      }
    };
    const schedule = () => { frame ||= requestAnimationFrame(render); };
    render();
    map.on('zoomend moveend', schedule);
    return () => { cancelAnimationFrame(frame); map.off('zoomend moveend', schedule); group.remove(); };
  }, [map, doc, visible]);
}
