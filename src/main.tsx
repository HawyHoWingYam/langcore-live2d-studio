import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import PetApp from './PetApp';
import StageApp from './StageApp';
import { I18nProvider } from './i18n/translations';

const isPetMode =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'pet';

const query = new URLSearchParams(window.location.search);
const parentDriven = isPetMode && query.get('stage') === '1' &&
  (query.get('externalAudio') === '1' || ['stage_primary', 'preview'].includes(query.get('role') ?? ''));

if (isPetMode && typeof document !== 'undefined') {
  document.documentElement.classList.add('pet-transparent-mode');
  document.body.classList.add('pet-transparent-mode');
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>{parentDriven ? <StageApp /> : isPetMode ? <PetApp /> : <App />}</I18nProvider>
  </StrictMode>
);
