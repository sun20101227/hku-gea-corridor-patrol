import { lazy, StrictMode, Suspense, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import './index.css';
import { LocaleProvider } from './i18n';
import { AuthProvider } from './contexts/AuthContext';
import { startViewTransitionSafe } from './motion';
import App from './App';
import { initStreamOrigin } from './services/api';

type PhotoAnalysisModule = typeof import('./components/PhotoAnalysisPage');

let photoPagePromise: Promise<PhotoAnalysisModule> | null = null;

/**
 * Cached dynamic loader for the stand-alone photo analysis route (#/analyze).
 * Clears the cached promise on rejection so transient network hiccups can retry cleanly.
 */
function loadPhotoAnalysisPage(): Promise<PhotoAnalysisModule> {
  if (!photoPagePromise) {
    photoPagePromise = import('./components/PhotoAnalysisPage').catch((err) => {
      photoPagePromise = null;
      throw err;
    });
  }
  return photoPagePromise;
}

const PhotoAnalysisPage = lazy(loadPhotoAnalysisPage);

function isAnalyzeRoute(): boolean {
  return window.location.hash.replace(/^#\/?/, '').startsWith('analyze');
}

function PhotoRouteSkeleton() {
  return (
    <div
      className="sentinel-ambient-bg flex min-h-screen flex-col text-[var(--text-primary)]"
      aria-busy="true"
    >
      <header className="glass-toolbar sticky top-0 z-40 w-full">
        <div className="relative z-10 mx-auto flex h-[52px] max-w-[1440px] items-center justify-between px-3 sm:px-5 lg:px-6">
          <div className="flex items-center gap-2.5">
            <div className="squircle-xs h-7 w-7 bg-[var(--surface-control)]" />
            <div className="h-4 w-36 rounded-full bg-[var(--surface-control)]" />
          </div>
          <div className="flex items-center gap-2">
            <div className="h-8 w-28 rounded-full bg-[var(--surface-control)]" />
            <div className="h-8 w-16 rounded-full bg-[var(--surface-control)]" />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-3 py-3.5 sm:px-5 lg:px-6">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(360px,1fr)] xl:gap-5">
          <div className="glass-panel squircle-panel h-[480px]" />
          <div className="glass-panel squircle-panel h-[480px]" />
        </div>
      </main>
    </div>
  );
}

function Root() {
  const [analyze, setAnalyze] = useState(isAnalyzeRoute);
  const navSeqRef = useRef(0);

  // Proactively warm the PhotoAnalysisPage chunk during idle time so route switches never blank
  useEffect(() => {
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    const warm = () => {
      void loadPhotoAnalysisPage().catch(() => {});
    };

    if (typeof win.requestIdleCallback === 'function') {
      const idleId = win.requestIdleCallback(warm, { timeout: 800 });
      return () => {
        if (typeof win.cancelIdleCallback === 'function') {
          win.cancelIdleCallback(idleId);
        }
      };
    }

    const timerId = window.setTimeout(warm, 800);
    return () => window.clearTimeout(timerId);
  }, []);

  // Pre-resolve the lazy module BEFORE triggering ViewTransition so frame 1 renders synchronously
  useEffect(() => {
    const onHash = () => {
      const seq = ++navSeqRef.current;
      const next = isAnalyzeRoute();

      const commitRoute = () => {
        if (seq !== navSeqRef.current) return;
        startViewTransitionSafe(() => {
          flushSync(() => {
            setAnalyze(next);
          });
          window.scrollTo(0, 0);
        });
      };

      if (!next) {
        commitRoute();
        return;
      }

      void loadPhotoAnalysisPage()
        .catch(() => loadPhotoAnalysisPage())
        .catch(() => undefined)
        .then(() => {
          commitRoute();
        });
    };

    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  if (analyze) {
    return (
      <Suspense fallback={<PhotoRouteSkeleton />}>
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

void initStreamOrigin().finally(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <LocaleProvider>
        <Root />
      </LocaleProvider>
    </StrictMode>
  )
);
