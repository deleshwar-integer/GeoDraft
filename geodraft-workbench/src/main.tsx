import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { App } from './app/App';
import { AppProviders } from './app/AppProviders';

const root = document.getElementById('app');
if (!root) throw new Error('Workbench root is missing.');

createRoot(root).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
);
