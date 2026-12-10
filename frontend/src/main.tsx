import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { LocaleProvider } from './i18n';
import { AuthProvider } from './contexts/AuthContext';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LocaleProvider>
      <AuthProvider>
        <App />
      </AuthProvider>
    </LocaleProvider>
  </StrictMode>
);
