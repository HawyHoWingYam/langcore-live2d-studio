import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

const App = lazy(() => import('./App'));
const PetApp = lazy(() => import('./PetApp'));
const StageApp = lazy(() => import('./StageApp'));
const I18nProvider = lazy(async () => ({ default: (await import('./i18n/translations')).I18nProvider }));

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
    <Suspense fallback={null}>
      {parentDriven ? <StageApp /> : <I18nProvider>{isPetMode ? <PetApp /> : <App />}</I18nProvider>}
    </Suspense>
  </StrictMode>
);
