import { lazy, StrictMode, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { LocaleProvider } from './i18n';
import { AuthProvider } from './contexts/AuthContext';
import App from './App';

// Stand-alone photo analysis page (#/analyze), independent of live patrol.
const PhotoAnalysisPage = lazy(() => import('./components/PhotoAnalysisPage'));

function isAnalyzeRoute(): boolean {
  return window.location.hash.replace(/^#\/?/, '').startsWith('analyze');
}

function Root() {
  const [analyze, setAnalyze] = useState(isAnalyzeRoute);
  useEffect(() => {
    const onHash = () => {
      setAnalyze(isAnalyzeRoute());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (analyze) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-[var(--surface-canvas)]" />}>
        <PhotoAnalysisPage />
      </Suspense>
    );
  }
  return (
    <AuthProvider>
      <App />
    </AuthProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <Root />
    </LocaleProvider>
  </StrictMode>
);
