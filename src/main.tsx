import { createRoot } from 'react-dom/client';
import { bootstrapCachedBranding } from './lib/branding.ts';
import App from './App.tsx';
import './index.css';

// Synchronously apply cached institution theme variables before initial render to avoid FOUT
bootstrapCachedBranding();

createRoot(document.getElementById('root')!).render(<App />);
