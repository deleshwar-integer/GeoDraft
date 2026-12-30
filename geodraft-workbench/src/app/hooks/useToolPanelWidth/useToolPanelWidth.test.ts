import { describe, expect, it } from 'vitest';
import { TOOL_PANEL_MIN, clampToolPanelWidth, defaultToolPanelWidth, toolPanelMax, TOOLS_WIDTH } from './useToolPanelWidth';

describe('toolPanelMax', () => {
  it('is 25% of the viewport, kept between 265px and 360px', () => {
    expect(toolPanelMax(1920)).toBe(360);
    expect(toolPanelMax(1280)).toBe(320);
    expect(toolPanelMax(800)).toBe(265);
  });
});

describe('clampToolPanelWidth', () => {
  it('never goes past the responsive maximum', () => {
    expect(clampToolPanelWidth(900, 1920)).toBe(360);
    expect(clampToolPanelWidth(500, 1280)).toBe(320);
  });

  it('never goes below the minimum', () => {
    expect(clampToolPanelWidth(40, 1920)).toBe(TOOL_PANEL_MIN);
  });

  it('keeps a width in range, rounded to whole pixels', () => {
    expect(clampToolPanelWidth(300.6, 1920)).toBe(301);
  });
});

describe('defaultToolPanelWidth', () => {
  it('leaves more of the screen to the map on the steps with tools', () => {
    expect(defaultToolPanelWidth('forms', 1536)).toBe(360);
    expect(defaultToolPanelWidth('tools', 1536)).toBe(TOOLS_WIDTH);
  });
});
