import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { BASE } from './api.js';
import App from './App.jsx';
import DatePickerHost from './components/DatePicker.jsx';
import LoadingScreenHost from './components/LoadingScreen.jsx';
import './styles.css';

// After a new version is deployed, a tab opened before it can ask for a file that is gone: reload once to get the new
// version (the time kept in history.state stops a second reload if the file is really missing).
window.addEventListener('vite:preloadError', (e) => {
  if (Date.now() - (window.history.state?.reloadedAt ?? 0) < 30_000) return;
  e.preventDefault();
  window.history.replaceState({ ...window.history.state, reloadedAt: Date.now() }, '');
  window.location.reload();
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <BrowserRouter basename={BASE || undefined}>
      <App />
      <DatePickerHost />
      <LoadingScreenHost />
    </BrowserRouter>
  </StrictMode>,
);
