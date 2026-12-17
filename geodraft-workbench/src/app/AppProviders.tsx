import type { ReactNode } from 'react';
import { BoundaryProvider } from '../modules/boundary';
import { CadProvider } from '../modules/cad';
import { EditorProvider } from '../modules/editor';
import { FieldProvider } from '../modules/field';
import { LayersProvider } from '../modules/layers';
import { RunProvider } from '../modules/run';
import { SmartDraftingProvider } from '../modules/smart-drafting';
import { ViewportClipProvider } from '../modules/viewport-clip';
import { ThemeProvider } from './theme';

/** State of every module, ordered so that each provider can read the ones above it. */
export function AppProviders({ children }: { children: ReactNode }) {
  return <ThemeProvider>
    <BoundaryProvider>
      <FieldProvider>
        <CadProvider>
          <RunProvider>
            <LayersProvider>
              <EditorProvider>
                <SmartDraftingProvider>
                  <ViewportClipProvider>{children}</ViewportClipProvider>
                </SmartDraftingProvider>
              </EditorProvider>
            </LayersProvider>
          </RunProvider>
        </CadProvider>
      </FieldProvider>
    </BoundaryProvider>
  </ThemeProvider>;
}
