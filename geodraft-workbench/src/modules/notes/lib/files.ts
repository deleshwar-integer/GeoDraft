import { FILE_TYPES, NOTE_LIMITS } from '../../../../shared/notes/note-api';

export const ACCEPTED_FILES = FILE_TYPES.join(',');

/** Why a file cannot be attached, or null. The server checks the contents as well. */
export function fileProblem({ name, type, size }: Pick<File, 'name' | 'type' | 'size'>): string | null {
  if (!(FILE_TYPES as readonly string[]).includes(type)) return `“${name}” cannot be attached. Choose an image (PNG, JPEG, WebP, GIF) or a PDF file.`;
  if (size > NOTE_LIMITS.fileBytes) return `“${name}” is larger than ${NOTE_LIMITS.fileBytes / 1024 / 1024} MB.`;
  if (!size) return `“${name}” is empty.`;
  return name.length > NOTE_LIMITS.fileName ? 'Give the file a shorter name first.' : null;
}

export const sizeText = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** For example "Screenshot 2026-12-31 14.05.09.png". A colon is not allowed in a file name on Windows. */
export function screenshotName(date: Date) {
  const two = (value: number) => String(value).padStart(2, '0');
  return `Screenshot ${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(two).join('.')}.png`;
}

interface Box { left: number; top: number; width: number; height: number }
interface Size { width: number; height: number }

/** Which part of a picture of the page shows `box`. The whole picture when it shows something else, such as another window. */
export function cropOf(box: Box, page: Size, picture: Size): Box {
  const across = picture.width / page.width, down = picture.height / page.height;
  if (Math.abs(across / down - 1) > 0.02) return { left: 0, top: 0, ...picture };
  const left = Math.max(0, Math.round(box.left * across)), top = Math.max(0, Math.round(box.top * down));
  return { left, top, width: Math.min(picture.width - left, Math.round(box.width * across)), height: Math.min(picture.height - top, Math.round(box.height * down)) };
}
