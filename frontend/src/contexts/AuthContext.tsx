import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AUTH_CHANGED_EVENT,
  AUTH_REQUIRED_EVENT,
  AUTH_RESET_EVENT,
  ApiError,
  fetchAuthMe,
  postLogin,
  postLogout,
  type AuthInfo,
} from '../services/api';

export { AUTH_RESET_EVENT };
import type { ActionResult } from '../types/sentinel';

const AUTH_PROMPT_DEBOUNCE_MS = 400;

export interface AuthContextValue {
  authEnabled: boolean;
  passwordSet: boolean;
  authenticated: boolean;
  username: string;
  loading: boolean;
  isWriteLocked: boolean;
  modalOpen: boolean;
  modalReason: string | null;
  openSignIn: (reason?: string, onSuccessRetry?: () => void) => void;
  closeSignIn: () => void;
  refreshAuth: () => Promise<AuthInfo | null>;
  login: (username: string, password: string) => Promise<ActionResult>;
  logout: () => Promise<ActionResult>;
}

const defaultAuthContext: AuthContextValue = {
  authEnabled: false,
  passwordSet: false,
  authenticated: false,
  username: 'admin',
  loading: false,
  isWriteLocked: false,
  modalOpen: false,
  modalReason: null,
  openSignIn: () => {},
  closeSignIn: () => {},
  refreshAuth: async () => null,
  login: async () => ({ ok: false }),
  logout: async () => ({ ok: false }),
};

const AuthContext = createContext<AuthContextValue>(defaultAuthContext);

export function AuthProvider({
  enabled = true,
  children,
}: {
  enabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const [info, setInfo] = useState<AuthInfo | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [modalReason, setModalReason] = useState<string | null>(null);

  const disposedRef = useRef(false);
  const authEpochRef = useRef(0);
  const inflightRefreshRef = useRef<Promise<AuthInfo | null> | null>(null);
  const lastAuthPromptAtRef = useRef(0);
  const pendingRetryRef = useRef<(() => void) | null>(null);

  const refreshAuth = useCallback(async (): Promise<AuthInfo | null> => {
    if (!enabled) {
      if (!disposedRef.current) {
        setInfo(null);
        setLoading(false);
      }
      return null;
    }

    if (inflightRefreshRef.current) {
      return inflightRefreshRef.current;
    }

    const epoch = authEpochRef.current;
    const promise = (async (): Promise<AuthInfo | null> => {
      try {
        const next = await fetchAuthMe();
        if (!disposedRef.current && authEpochRef.current === epoch) {
          setInfo(next);
          setLoading(false);
        }
        return authEpochRef.current === epoch ? next : null;
      } catch {
        if (!disposedRef.current && authEpochRef.current === epoch) {
          setInfo(null);
          setLoading(false);
        }
        return null;
      } finally {
        if (authEpochRef.current === epoch) {
          inflightRefreshRef.current = null;
        }
      }
    })();

    inflightRefreshRef.current = promise;
    return promise;
  }, [enabled]);

  const openSignIn = useCallback(
    (reason?: string, onSuccessRetry?: () => void) => {
      if (onSuccessRetry) {
        pendingRetryRef.current = onSuccessRetry;
      }
      if (reason !== undefined) {
        setModalReason(reason);
      }
      setModalOpen(true);
      void refreshAuth();
    },
    [refreshAuth]
  );

  const closeSignIn = useCallback(() => {
    pendingRetryRef.current = null;
    setModalOpen(false);
    setModalReason(null);
  }, []);

  const login = useCallback(
    async (username: string, password: string): Promise<ActionResult> => {
      try {
        await postLogin(username, password);
        const refreshed = await refreshAuth();
        if (!disposedRef.current) {
          setInfo((prev) =>
            refreshed ?? {
              auth_enabled: prev?.auth_enabled ?? true,
              password_set: true,
              authenticated: true,
              username: username || prev?.username || 'admin',
            }
          );
          setModalOpen(false);
          setModalReason(null);
        }

        const retry = pendingRetryRef.current;
        pendingRetryRef.current = null;
        if (retry) {
          window.setTimeout(() => {
            if (!disposedRef.current) {
              retry();
            }
          }, 0);
        }
        return { ok: true };
      } catch (err) {
        if (err instanceof ApiError) {
          return {
            ok: false,
            error: {
              status: err.status,
              code: err.code,
              message: err.message,
              retryAfter: err.retryAfter,
            },
          };
        }
        return {
          ok: false,
          error: {
            status: 0,
            code: 'network_error',
            message: err instanceof Error ? err.message : 'Network request failed',
          },
        };
      }
    },
    [refreshAuth]
  );

  const logout = useCallback(async (): Promise<ActionResult> => {
    try {
      await postLogout();
      if (!disposedRef.current) {
        setInfo((prev) =>
          prev
            ? {
                ...prev,
                authenticated: false,
              }
            : prev
        );
      }
      await refreshAuth();
      return { ok: true };
    } catch (err) {
      if (err instanceof ApiError) {
        return {
          ok: false,
          error: {
            status: err.status,
            code: err.code,
            message: err.message,
            retryAfter: err.retryAfter,
          },
        };
      }
      return {
        ok: false,
        error: {
          status: 0,
          code: 'network_error',
          message: err instanceof Error ? err.message : 'Network request failed',
        },
      };
    }
  }, [refreshAuth]);

  useEffect(() => {
    disposedRef.current = false;
    void refreshAuth();

    const onAuthRequired = () => {
      if (disposedRef.current || !enabled) {
        return;
      }
      const now = Date.now();
      if (now - lastAuthPromptAtRef.current < AUTH_PROMPT_DEBOUNCE_MS) {
        return;
      }
      lastAuthPromptAtRef.current = now;
      setModalOpen(true);
      void refreshAuth();
    };

    const onAuthChanged = () => {
      if (disposedRef.current || !enabled) {
        return;
      }
      void refreshAuth();
    };

    const onAuthReset = () => {
      if (disposedRef.current) {
        return;
      }
      // Invalidate any stale in-flight /api/auth/me request and clear lock/modal immediately
      // so failing over to standalone_demo can never deadlock controls or hotkeys.
      authEpochRef.current += 1;
      inflightRefreshRef.current = null;
      pendingRetryRef.current = null;
      setInfo(null);
      setLoading(false);
      setModalOpen(false);
      setModalReason(null);
    };

    window.addEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
    window.addEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
    window.addEventListener(AUTH_RESET_EVENT, onAuthReset);

    return () => {
      disposedRef.current = true;
      window.removeEventListener(AUTH_REQUIRED_EVENT, onAuthRequired);
      window.removeEventListener(AUTH_CHANGED_EVENT, onAuthChanged);
      window.removeEventListener(AUTH_RESET_EVENT, onAuthReset);
    };
  }, [enabled, refreshAuth]);

  const authEnabled = Boolean(enabled && info?.auth_enabled);
  const passwordSet = Boolean(info?.password_set);
  const authenticated = Boolean(info?.authenticated);
  const username = info?.username ?? 'admin';
  const isWriteLocked = authEnabled && !authenticated;

  const value = useMemo<AuthContextValue>(
    () => ({
      authEnabled,
      passwordSet,
      authenticated,
      username,
      loading,
      isWriteLocked,
      modalOpen,
      modalReason,
      openSignIn,
      closeSignIn,
      refreshAuth,
      login,
      logout,
    }),
    [
      authEnabled,
      passwordSet,
      authenticated,
      username,
      loading,
      isWriteLocked,
      modalOpen,
      modalReason,
      openSignIn,
      closeSignIn,
      refreshAuth,
      login,
      logout,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
