import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './ui/AppShell';
import './theme.css';

const container = document.getElementById('root');
if (container !== null) {
  createRoot(container).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
