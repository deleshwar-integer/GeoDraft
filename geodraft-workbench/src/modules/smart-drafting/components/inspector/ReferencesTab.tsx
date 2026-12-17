import { useState } from 'react';
import { Badge, Button, Checkbox, Field, FileInput, Notice, SectionLabel, SelectField, Textarea, TextInput } from '../../../../shared/ui';
import { addReference, removeReference, type Grade, type NewReference, type ReferenceQuality } from '../../api/drafting-api';
import { sourceLayer } from '../../adapter/references';
import { readCoordinates } from '../../lib/coordinates';
import { useWorkspace } from '../../state/SmartDraftingProvider';
import { Facts } from '../fields';

const GRADES: Record<Grade, { tone: 'success' | 'info' | 'warning' | 'error'; text: string }> = {
  verified: { tone: 'success', text: 'Verified' }, usable: { tone: 'info', text: 'Usable' }, weak: { tone: 'warning', text: 'Weak' }, rejected: { tone: 'error', text: 'Not usable' },
};
const percent = (value: number | null | undefined) => value === null || value === undefined ? null : `${Math.round(value * 100)}%`;
/** The server limits the size of a request, and a file grows by a third when it is sent as text. */
const MAX_FILE_BYTES = 12 * 1024 * 1024;

function QualityFacts({ quality }: { quality: ReferenceQuality }) {
  const rows = [
    ['Resolution', quality.resolution_m === null ? null : `${quality.resolution_m.toFixed(2)} m per pixel`],
    ['Georeferencing', quality.horizontal_accuracy_m === null ? 'Not verified' : `Stated accuracy ${quality.horizontal_accuracy_m} m`],
    ['Edges visible', percent(quality.edge_visibility)], ['Shadow', percent(quality.shadow_fraction)], ['Vegetation', percent(quality.vegetation_fraction)],
    ['Age', quality.age_years === null ? null : `${quality.age_years} years`], ['Licence', quality.licence || quality.attribution || null],
  ] as const;
  return <Facts rows={rows.map(([name, value]) => value !== null && ([name, value] as const))} />;
}

async function base64(file: File) {
  const url = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The file could not be read.'));
    reader.readAsDataURL(file);
  });
  return url.slice(url.indexOf(',') + 1);
}

function AddReference({ runId, onAdded }: { runId: string; onAdded(): Promise<void> }) {
  const [name, setName] = useState(''), [kind, setKind] = useState<NewReference['kind']>('survey'), [accuracy, setAccuracy] = useState('');
  const [input, setInput] = useState<'points' | 'file'>('points'), [text, setText] = useState(''), [file, setFile] = useState<File | null>(null);
  const [crs, setCrs] = useState(''), [layer, setLayer] = useState(''), [licence, setLicence] = useState(''), [approved, setApproved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null), [busy, setBusy] = useState(false);

  async function contents(): Promise<Pick<NewReference, 'format' | 'data' | 'crs' | 'layer'>> {
    if (input === 'points') {
      const { points, problem: wrong } = readCoordinates(text);
      if (wrong) throw new Error(wrong);
      return { format: 'points', data: points };
    }
    if (!file) throw new Error('Choose a file first.');
    if (file.size > MAX_FILE_BYTES) throw new Error('This file is too large. Clip it to the project area first.');
    if (/\.gpkg$/i.test(file.name)) return { format: 'gpkg', data: await base64(file), ...(layer.trim() && { layer: layer.trim() }) };
    try {
      return { format: 'geojson', data: JSON.parse(await file.text()), ...(crs.trim() && { crs: crs.trim() }) };
    } catch {
      throw new Error('This file is not a GeoPackage or valid GeoJSON.');
    }
  }
  async function add() {
    setBusy(true);
    setProblem(null);
    try {
      const metres = accuracy.trim() ? Number(accuracy) : undefined;
      if (metres !== undefined && !(metres > 0)) throw new Error('The accuracy must be a distance in metres above zero.');
      await addReference(runId, { name: name.trim(), kind, accuracy_m: metres, licence: licence.trim() || undefined, approved, ...await contents() });
      await onAdded();
      setName(''); setText(''); setFile(null); setApproved(false);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return <details className="rounded-md border border-surface-200 p-2">
    <summary className="cursor-pointer text-sm font-semibold text-surface-800">Add a reference</summary>
    <div className="mt-2 grid gap-2">
      <Field label="Name"><TextInput value={name} maxLength={120} onChange={event => setName(event.target.value)} /></Field>
      <Field label="What it is" group><SelectField size="sm" aria-label="What it is" value={kind} onValueChange={value => setKind(value as NewReference['kind'])}>
        <option value="survey">Survey measurement</option><option value="reference">Other reference data</option><option value="derived">Traced from imagery</option>
      </SelectField></Field>
      <Field label="Stated horizontal accuracy, metres" hint="Leave empty if it is not known. The reference then counts as weak.">
        <TextInput value={accuracy} inputMode="decimal" onChange={event => setAccuracy(event.target.value)} />
      </Field>
      <Field label="Data" group><SelectField size="sm" aria-label="Data" value={input} onValueChange={value => setInput(value as typeof input)}>
        <option value="points">Coordinates</option><option value="file">GeoJSON or GeoPackage file</option>
      </SelectField></Field>
      {input === 'points' ? <Field label="One coordinate per line" hint="X, Y in drawing coordinates, or LL latitude, longitude. Add a label after it if you like.">
        <Textarea value={text} rows={4} spellCheck={false} onChange={event => setText(event.target.value)} />
      </Field> : <>
        <FileInput variant="button" size="sm" accept=".geojson,.json,.gpkg" value={file} onChange={setFile} />
        {file && (/\.gpkg$/i.test(file.name)
          ? <Field label="Layer name" hint="Leave empty for the first layer."><TextInput value={layer} onChange={event => setLayer(event.target.value)} /></Field>
          : <Field label="Coordinate system" hint="Leave empty for WGS84. Otherwise a code such as EPSG:3435."><TextInput value={crs} onChange={event => setCrs(event.target.value)} /></Field>)}
      </>}
      <Field label="Source and licence"><TextInput value={licence} maxLength={500} onChange={event => setLicence(event.target.value)} /></Field>
      <label className="flex items-start gap-2 text-xs">
        <Checkbox checked={approved} onCheckedChange={on => setApproved(on === true)} className="mt-0.5" />I may use this data for drafting under its licence.
      </label>
      {problem && <Notice tone="error">{problem}</Notice>}
      <Button size="sm" disabled={busy || !name.trim() || !approved} onClick={() => void add()}>{busy ? 'Adding…' : 'Add reference'}</Button>
    </div>
  </details>;
}

/** Where reference geometry comes from and how far each source can be trusted. */
export function ReferencesTab({ runId }: { runId: string }) {
  const { workspace, run, hidden } = useWorkspace(), [problem, setProblem] = useState<string | null>(null), sources = run?.sources ?? [], surveyed = run?.points.filter(point => point.kind === 'survey').length ?? 0;
  const remove = (id: string) => {
    setProblem(null);
    removeReference(runId, id).then(() => workspace.reloadReferences()).catch((error: Error) => setProblem(error.message));
  };
  return <div className="grid gap-3">
    <p className="text-2xs text-surface-500">A sharp picture is not an accurate one. Only a source with a stated accuracy of 0.30 m or better can suggest moving a line, and no source can change a verified width.</p>
    {!!run?.points.length && <p className="text-xs text-surface-600">This run has {surveyed} survey points and {run.points.length - surveyed} checkpoints that the engine calculated. NOD snaps to both. The calculated ones were not surveyed.</p>}
    {!sources.length && <p className="text-sm text-surface-500">No reference sources yet. A Stage 2 result of this run appears here by itself.</p>}
    {sources.map(({ id, name, kind, quality, lines, points }) => {
      const off = hidden.has(sourceLayer(id));
      return <article key={id} className="grid gap-1.5 rounded-md border border-surface-200 p-2">
        <div className="flex items-center justify-between gap-2"><SectionLabel>{name}</SectionLabel><Badge tone={GRADES[quality.grade].tone}>{GRADES[quality.grade].text}</Badge></div>
        <QualityFacts quality={quality} />
        {quality.reasons.length > 0 && <ul className="list-disc pl-4 text-2xs text-surface-600">{quality.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>}
        <div className="flex items-center gap-1.5 text-2xs text-surface-500">
          <span className="flex-1">{lines.length} lines, {points.length} points</span>
          <Button size="xs" variant="secondary" onClick={() => workspace.showSource(id, off)}>{off ? 'Show' : 'Hide'}</Button>
          {kind !== 'imagery' && <Button size="xs" variant="secondary" onClick={() => remove(id)}>Remove</Button>}
        </div>
      </article>;
    })}
    {problem && <Notice tone="error">{problem}</Notice>}
    <AddReference key={runId} runId={runId} onAdded={() => workspace.reloadReferences()} />
  </div>;
}
