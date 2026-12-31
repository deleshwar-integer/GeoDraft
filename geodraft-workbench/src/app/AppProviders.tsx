import type { ReactNode } from 'react';
import { AuthProvider } from '../modules/auth';
import { BoundaryProvider } from '../modules/boundary';
import { CadProvider } from '../modules/cad';
import { CheckpointsProvider } from '../modules/checkpoints';
import { EditorProvider } from '../modules/editor';
import { FieldProvider } from '../modules/field';
import { LayersProvider } from '../modules/layers';
import { NotesProvider } from '../modules/notes';
import { ProjectsProvider } from '../modules/projects';
import { ReferencesProvider } from '../modules/references';
import { RunProvider } from '../modules/run';
import { SectionsProvider } from '../modules/sections';
import { SmartDraftingProvider } from '../modules/smart-drafting';
import { ViewportClipProvider } from '../modules/viewport-clip';
import { ThemeProvider } from './theme';

/** State of every module, ordered so that each provider can read the ones above it. */
export function AppProviders({ children }: { children: ReactNode }) {
  return <ThemeProvider><AuthProvider><ProjectsProvider>
    <BoundaryProvider>
      <FieldProvider>
        <CadProvider>
          <RunProvider>
            <LayersProvider>
              <EditorProvider><CheckpointsProvider><SectionsProvider><NotesProvider><ReferencesProvider>
                <SmartDraftingProvider>
                  <ViewportClipProvider>{children}</ViewportClipProvider>
                </SmartDraftingProvider>
              </ReferencesProvider></NotesProvider></SectionsProvider></CheckpointsProvider></EditorProvider>
            </LayersProvider>
          </RunProvider>
        </CadProvider>
      </FieldProvider>
    </BoundaryProvider>
  </ProjectsProvider></AuthProvider></ThemeProvider>;
}
