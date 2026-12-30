import type { RunReport } from '../api/run-api';

export function regridStatus(report: RunReport | null | undefined) {
  if (report?.parcels) {
    const result = report.parcels;
    if (result.status === 'disabled') return 'Parcel boundaries were not requested.';
    const sources = [...new Set((result.sources ?? []).filter(source => (source.parcel_count ?? 0) > 0).map(source => source.source))].join(', ');
    const count = `${result.parcel_count} parcel outlines loaded${sources ? ' from ' + sources : ''}.`;
    const issues = (result.issues ?? []).join(' ');
    const addresses = typeof result.house_number_count === 'number' ? `${result.house_number_count} house numbers available. Zoom in to see them; click a parcel for its address.` : '';
    const uncovered = (result.counties ?? []).filter(county => county.status !== 'success').map(county => county.name).join(', ');
    return [count, addresses, result.status === 'partial' ? 'Coverage is incomplete.' : '', issues,
      uncovered ? 'Unresolved areas: ' + uncovered + '.' : '',
      result.parcel_count > 0 ? 'Parcel boundaries are shown in Layers.' : 'Try a different source or upload parcel GeoJSON.'].filter(Boolean).join(' ');
  }
  const result = report?.regrid;
  if (!result) return '';
  switch (result.status) {
    case 'disabled': return 'Regrid parcels were not requested for this run.';
    case 'empty': return 'Regrid returned 0 parcels. Check your account coverage: trial access is limited to seven counties.';
    case 'unavailable': return `Regrid parcels could not be retrieved. ${result.error || 'Check your API key, account access and quota.'}`;
    case 'possibly_truncated': return `Regrid: ${result.parcel_count ?? 0} parcels loaded. The request limit was reached; coverage may be incomplete.`;
    case 'success': return `Regrid: ${result.parcel_count ?? 0} parcels loaded. Enable Parcel boundaries (Regrid) in Layers to view them.`;
    default: return '';
  }
}
