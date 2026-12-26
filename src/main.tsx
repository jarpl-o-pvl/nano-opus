import { createRoot } from 'react-dom/client';
import '@fontsource-variable/caveat/index.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-mono/latin-600.css';
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-sans/latin-700.css';
import './styles.css';
import './styles-fixes.css';
import App from './App';

const root = document.getElementById('root');
if (!root) throw new Error('Root element was not found.');

createRoot(root).render(<App />);
