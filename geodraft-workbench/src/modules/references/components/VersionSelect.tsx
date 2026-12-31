import { useEffect, useState } from 'react';
import type { Checkpoint } from '../../../../shared/draft/checkpoint-api';
import { SelectField } from '../../../shared/ui';
import { getCheckpoints } from '../../checkpoints';

interface VersionSelectProps {
  drawingId: string;
  label: string;
  /** The checkpoint, or null for the latest version. */
  value: Pick<Checkpoint, 'id' | 'name'> | null;
  onChange(checkpoint: string | null): void;
  size?: 'sm' | 'md';
  className?: string;
}

/** The latest version of a drawing, or one of its checkpoints. */
export function VersionSelect({ drawingId, label, value, onChange, size, className }: VersionSelectProps) {
  const [checkpoints, setCheckpoints] = useState<Checkpoint[]>([]);
  useEffect(() => {
    let active = true;
    setCheckpoints([]);
    getCheckpoints(drawingId).then(list => { if (active) setCheckpoints(list); }).catch(() => {});
    return () => { active = false; };
  }, [drawingId]);
  return <SelectField size={size} className={className} aria-label={label} value={value?.id ?? 'latest'} onValueChange={next => onChange(next === 'latest' ? null : next)}>
    <option value="latest">Latest version</option>
    {value && !checkpoints.some(checkpoint => checkpoint.id === value.id) && <option value={value.id}>{value.name}</option>}
    {checkpoints.map(({ id, name, createdAt }) => <option key={id} value={id}>{name}, {new Date(createdAt).toLocaleDateString()}</option>)}
  </SelectField>;
}
