import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Join class names and resolve Tailwind conflicts, so a caller's className overrides the component default. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
