export interface RunProgress {
  /** The stage the engine is on, counted from 1. */
  step: number;
  total: number;
  /** What it is doing, for example "Fetching OpenStreetMap roads". */
  label: string;
}

const STAGE_LINE = /^\[(\d+)\/(\d+)\]\s*(.*?)\s*\.*\s*$/;

/**
 * Read the engine's stage markers ("[2/5] Fetching OpenStreetMap roads...") from the tail of its progress log.
 * The log only carries stage starts, so the result says which stage is running, not how far through it the engine is.
 */
export function parseProgress(log: string): RunProgress | null {
  let latest: RunProgress | null = null;
  for (const line of log.split(/\r?\n/)) {
    const match = STAGE_LINE.exec(line.trim());
    if (!match) continue;
    const step = Number(match[1]);
    const total = Number(match[2]);
    if (total < 1 || step < 1 || step > total) continue;
    if (!latest || step >= latest.step) latest = { step, total, label: match[3] };
  }
  return latest;
}

/** 0-100 for a progress bar. The running stage counts as half done, so the bar neither sits empty on stage 1 nor fills early. */
export function progressPercent({ step, total }: RunProgress) {
  return Math.round(((step - 0.5) / total) * 100);
}
