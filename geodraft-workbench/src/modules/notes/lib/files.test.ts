import { describe, expect, it } from 'vitest';
import { cropOf, fileProblem, screenshotName, sizeText } from './files';

describe('files for a note', () => {
  it('takes pictures and PDF files up to 20 MB', () => {
    expect(fileProblem({ name: 'a.png', type: 'image/png', size: 20 * 1024 * 1024 })).toBeNull();
    expect(fileProblem({ name: 'a.png', type: 'image/png', size: 20 * 1024 * 1024 + 1 })).toContain('larger than 20 MB');
    expect(fileProblem({ name: 'a.svg', type: 'image/svg+xml', size: 9 })).toContain('cannot be attached');
    expect(fileProblem({ name: 'a.pdf', type: 'application/pdf', size: 0 })).toContain('empty');
  });

  it('writes sizes and names of screenshots', () => {
    expect([sizeText(10), sizeText(2048), sizeText(1.5 * 1024 * 1024)]).toEqual(['1 KB', '2 KB', '1.5 MB']);
    expect(screenshotName(new Date(2026, 11, 31, 14, 5, 9))).toBe('Screenshot 2026-12-31 14.05.09.png');
  });

  it('cuts the map out of a picture of the page, at any screen scale', () => {
    const box = { left: 400, top: 40, width: 1100, height: 900 };
    expect(cropOf(box, { width: 1500, height: 950 }, { width: 3000, height: 1900 })).toEqual({ left: 800, top: 80, width: 2200, height: 1800 });
    // Never past the edge of the picture.
    expect(cropOf({ ...box, height: 950 }, { width: 1500, height: 950 }, { width: 1500, height: 950 }).height).toBe(910);
  });

  it('keeps the whole picture when another window was chosen', () => {
    expect(cropOf({ left: 400, top: 40, width: 1100, height: 900 }, { width: 1500, height: 950 }, { width: 1920, height: 1080 })).toEqual({ left: 0, top: 0, width: 1920, height: 1080 });
  });
});
