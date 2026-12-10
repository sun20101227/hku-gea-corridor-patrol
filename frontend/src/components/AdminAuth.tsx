import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ChevronDown,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { localizeBackendError, useLocale } from '../i18n';
import { useReducedMotion } from '../motion';
import type { ActionError } from '../types/sentinel';
import { KitGlass, ModalShell } from './ui';

const POPOVER_EXIT_MS = 150;

/**
 * Admin sign-in control in TopBar + portaled ModalShell dialog (zIndex=70).
 * Viewing remains public; every control mutation requires the admin session.
 * A 401 from any control endpoint opens the modal via AuthContext without toast spam.
 */
export const AdminAuthButton = memo(function AdminAuthButton({
  enabled = true,
}: {
  enabled?: boolean;
}) {
  const { locale, t } = useLocale();
  const reducedMotion = useReducedMotion();
  const {
    authEnabled,
    passwordSet,
    authenticated,
    username,
    loading,
    modalOpen,
    modalReason,
    openSignIn,
    closeSignIn,
    refreshAuth,
    login,
    logout,
  } = useAuth();

  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errorObj, setErrorObj] = useState<ActionError | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const [busy, setBusy] = useState(false);
  const [shakeNonce, setShakeNonce] = useState(0);
  const [refreshingStatus, setRefreshingStatus] = useState(false);

  const [logoutMenuOpen, setLogoutMenuOpen] = useState(false);
  const [logoutMenuMounted, setLogoutMenuMounted] = useState(false);
  const [logoutMenuExiting, setLogoutMenuExiting] = useState(false);
  const [popoverCoords, setPopoverCoords] = useState<{ top: number; right: number } | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [logoutError, setLogoutError] = useState<ActionError | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Reset transient form state when modal closes
  useEffect(() => {
    if (!modalOpen) {
      setPassword('');
      setShowPassword(false);
      setErrorObj(null);
      setRetryCountdown(0);
    }
  }, [modalOpen]);

  // Live 1-second countdown when 429 rate-limit includes retryAfter
  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = window.setTimeout(() => {
      setRetryCountdown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [retryCountdown]);

  // Close signed-in popover if auth state changes
  useEffect(() => {
    if (!authenticated) {
      setLogoutMenuOpen(false);
      setLogoutError(null);
    }
  }, [authenticated]);

  // Smooth 150ms exit lifecycle for anchored logout popover (0ms under reduced motion)
  useEffect(() => {
    if (logoutMenuOpen) {
      setLogoutMenuMounted(true);
      setLogoutMenuExiting(false);
      return;
    }
    if (!logoutMenuMounted) return;
    if (reducedMotion) {
      setLogoutMenuMounted(false);
      setLogoutMenuExiting(false);
      return;
    }
    setLogoutMenuExiting(true);
    const timer = window.setTimeout(() => {
      setLogoutMenuMounted(false);
      setLogoutMenuExiting(false);
    }, POPOVER_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [logoutMenuOpen, logoutMenuMounted, reducedMotion]);

  // Compute right-aligned anchor coordinates for portaled popover (escapes glass-toolbar Backdrop Root)
  const updatePopoverCoords = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const right = Math.max(12, Math.round(window.innerWidth - rect.right));
    const top = Math.max(12, Math.min(window.innerHeight - 24, Math.round(rect.bottom + 8)));
    setPopoverCoords((prev) =>
      prev && prev.top === top && prev.right === right ? prev : { top, right }
    );
  }, []);

  useLayoutEffect(() => {
    if (!logoutMenuMounted) return;
    updatePopoverCoords();
    window.addEventListener('resize', updatePopoverCoords, { passive: true });
    window.addEventListener('scroll', updatePopoverCoords, { passive: true, capture: true });
    return () => {
      window.removeEventListener('resize', updatePopoverCoords);
      window.removeEventListener('scroll', updatePopoverCoords, true);
    };
  }, [logoutMenuMounted, updatePopoverCoords]);

  // Dismiss portaled logout confirmation popover on click-outside or Escape
  useEffect(() => {
    if (!logoutMenuOpen) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node)) return;
      const inTrigger = Boolean(triggerRef.current?.contains(event.target));
      const inPopover = Boolean(popoverRef.current?.contains(event.target));
      if (!inTrigger && !inPopover) {
        setLogoutMenuOpen(false);
        setLogoutError(null);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setLogoutMenuOpen(false);
        setLogoutError(null);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [logoutMenuOpen]);

  const handleCloseModal = useCallback(() => {
    if (busy) return;
    closeSignIn();
  }, [busy, closeSignIn]);

  const handleRefreshPasswordStatus = useCallback(async () => {
    if (refreshingStatus) return;
    setRefreshingStatus(true);
    try {
      await refreshAuth();
    } finally {
      setRefreshingStatus(false);
    }
  }, [refreshAuth, refreshingStatus]);

  const handleSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (busy || password.length === 0 || retryCountdown > 0) return;

      setBusy(true);
      setErrorObj(null);

      const res = await login(username || 'admin', password);
      setBusy(false);

      if (res.ok) {
        setPassword('');
        setShowPassword(false);
        setErrorObj(null);
        setRetryCountdown(0);
        return;
      }

      const err: ActionError = res.error ?? {
        status: 0,
        code: 'network_error',
        message: 'Network request failed',
      };
      setErrorObj(err);

      if (err.code === 'rate_limited' || err.status === 429) {
        if (typeof err.retryAfter === 'number' && err.retryAfter > 0) {
          setRetryCountdown(err.retryAfter);
        }
      }

      if (err.code === 'bad_credentials' || err.status === 401) {
        setShakeNonce((n) => n + 1);
        window.requestAnimationFrame(() => {
          inputRef.current?.focus();
          inputRef.current?.select();
        });
      }
    },
    [busy, login, password, retryCountdown, username]
  );

  const handleConfirmLogout = useCallback(async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    setLogoutError(null);
    const res = await logout();
    setLogoutBusy(false);
    if (res.ok) {
      setLogoutMenuOpen(false);
      setLogoutError(null);
    } else {
      setLogoutError(
        res.error ?? {
          status: 0,
          code: 'network_error',
          message: 'Network request failed',
        }
      );
    }
  }, [logout, logoutBusy]);

  if (!enabled || !authEnabled) return null;

  const displayName = username || 'admin';
  const effectiveError: ActionError | null = errorObj
    ? retryCountdown > 0 && (errorObj.code === 'rate_limited' || errorObj.status === 429)
      ? { ...errorObj, retryAfter: retryCountdown }
      : errorObj
    : null;

  const modalHeader = (
    <div className="flex items-start justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-4">
      <div className="flex min-w-0 items-center gap-3">
        <span
          className="squircle-control flex h-9 w-9 shrink-0 items-center justify-center border border-[var(--border-subtle)] bg-[var(--surface-sunken)] text-[var(--text-primary)]"
          aria-hidden="true"
        >
          <Lock className="h-4 w-4" strokeWidth={2} />
        </span>
        <div className="min-w-0">
          <h2
            id="admin-login-title"
            className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--text-primary)]"
          >
            {t('管理员登录', 'Admin Sign-In')}
          </h2>
          <p className="mt-0.5 text-[12px] text-[var(--text-secondary)]">
            {t(
              '控制巡查、云台、阈值与基准图需要管理员权限',
              'Patrol, gimbal, threshold & baseline controls require admin access'
            )}
          </p>
        </div>
      </div>

      <button
        ref={closeBtnRef}
        type="button"
        onClick={handleCloseModal}
        aria-label={t('关闭登录窗口', 'Close sign-in dialog')}
        className="apple-press inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-control)] text-[var(--text-secondary)] hover:bg-[var(--surface-control-hover)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
      >
        <X className="h-4 w-4" strokeWidth={2} />
      </button>
    </div>
  );

  const modalFooter = (
    <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] px-5 py-3.5">
      <button
        type="button"
        onClick={handleCloseModal}
        disabled={busy}
        className="apple-press inline-flex h-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-4 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {t('取消', 'Cancel')}
      </button>
      <button
        type="submit"
        form="admin-login-form"
        disabled={busy || password.length === 0 || retryCountdown > 0}
        className="apple-press inline-flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded-full px-4 text-[12.5px] font-semibold hover:opacity-92 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)] disabled:cursor-not-allowed disabled:opacity-45"
        style={{
          backgroundColor: 'var(--action-primary-bg)',
          color: 'var(--action-primary-fg)',
        }}
      >
        {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
        <span>
          {busy
            ? t('登录中…', 'Signing in…')
            : retryCountdown > 0
              ? t(`请等待 ${retryCountdown}s`, `Wait ${retryCountdown}s`)
              : t('登录', 'Sign in')}
        </span>
      </button>
    </div>
  );

  return (
    <>
      <div className="relative shrink-0">
        {authenticated ? (
          <button
            ref={triggerRef}
            type="button"
            onClick={() => {
              setLogoutError(null);
              setLogoutMenuOpen((prev) => !prev);
            }}
            aria-expanded={logoutMenuOpen}
            aria-haspopup="dialog"
            aria-label={t('管理员已登录，打开账户菜单', 'Signed in as admin — open account menu')}
            title={t(
              '已以管理员身份登录 · 点击管理会话',
              'Signed in as admin · Click to manage session'
            )}
            data-glass="regular"
            data-glass-host=""
            className="relative inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <KitGlass kind="control" />
            <span className="relative z-10 inline-flex items-center gap-1.5 px-2.5 sm:px-3">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: 'var(--sem-clear-solid)' }}
                aria-hidden="true"
              />
              <span className="hidden sm:inline">{t('管理员', 'Admin')}</span>
              <ChevronDown
                className={`hidden h-3 w-3 shrink-0 text-[var(--text-secondary)] transition-transform duration-150 sm:inline ${
                  logoutMenuOpen ? 'rotate-180' : ''
                }`}
                strokeWidth={2}
                aria-hidden="true"
              />
            </span>
          </button>
        ) : (
          <button
            type="button"
            onClick={() => openSignIn()}
            aria-label={t('只读模式，点击登录管理员账号', 'Read-only mode — sign in as admin')}
            title={t(
              '只读模式：登录后才能控制云台、巡查与基准图',
              'Read-only: sign in to control gimbal, patrol & baselines'
            )}
            data-glass="regular"
            data-glass-host=""
            className="relative inline-flex h-8 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-full text-[12px] font-medium text-[var(--text-primary)] focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
          >
            <KitGlass kind="control" />
            <span className="relative z-10 inline-flex items-center gap-1.5 px-2.5 sm:px-3">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: 'var(--sem-warn-solid)' }}
                aria-hidden="true"
              />
              <Lock
                className="h-3.5 w-3.5 shrink-0 text-[var(--text-secondary)]"
                strokeWidth={2}
                aria-hidden="true"
              />
              <span className="hidden xl:inline">{t('只读 · 登录', 'Read-only · Sign in')}</span>
              <span className="hidden sm:inline xl:hidden">{t('登录', 'Sign in')}</span>
            </span>
          </button>
        )}
      </div>

      {/* Portaled origin-top-right Liquid Glass popover (escapes glass-toolbar Backdrop Root) */}
      {authenticated &&
        logoutMenuMounted &&
        popoverCoords &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label={t('管理员会话确认', 'Admin session menu')}
            className={`glass-elevated squircle-card fixed z-[65] w-[252px] origin-top-right p-3.5 text-left ${
              logoutMenuExiting ? 'popover-spring-exit' : 'popover-spring-enter'
            }`}
            style={{
              top: `${popoverCoords.top}px`,
              right: `${popoverCoords.right}px`,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full"
                  style={{
                    backgroundColor: 'var(--sem-clear-tint)',
                    color: 'var(--sem-clear-text)',
                  }}
                >
                  <ShieldCheck className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <div className="num-mono truncate text-[12px] font-semibold text-[var(--text-primary)]">
                    {displayName}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)]">
                    {t('控制权限已解锁', 'Control access active')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setLogoutMenuOpen(false);
                  setLogoutError(null);
                }}
                aria-label={t('关闭菜单', 'Close menu')}
                className="apple-press inline-flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <p className="mt-2.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
              {t(
                '退出后将恢复只读视图，云台与巡查操作需重新登录。',
                'Signing out returns to read-only view; controls will require signing in again.'
              )}
            </p>

            {logoutError && (
              <p
                role="alert"
                className="squircle-xs mt-2 px-2.5 py-1.5 text-[11.5px] font-medium"
                style={{
                  backgroundColor: 'var(--sem-danger-tint)',
                  color: 'var(--sem-danger-text)',
                  border: '1px solid var(--sem-danger-border)',
                }}
              >
                {localizeBackendError(logoutError, locale)}
              </p>
            )}

            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setLogoutMenuOpen(false);
                  setLogoutError(null);
                }}
                disabled={logoutBusy}
                className="apple-press inline-flex h-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-control)] px-3 text-[11.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--surface-control-hover)] focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
              >
                {t('保持登录', 'Stay signed in')}
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmLogout()}
                disabled={logoutBusy}
                className="apple-press inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 text-[11.5px] font-semibold focus:outline-none focus-visible:outline-2 focus-visible:outline-[var(--sem-danger-solid)] disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--sem-danger-tint)',
                  color: 'var(--sem-danger-text)',
                  border: '1px solid var(--sem-danger-border)',
                }}
              >
                {logoutBusy ? (
                  <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                ) : (
                  <LogOut className="h-3 w-3" aria-hidden="true" />
                )}
                <span>{t('退出登录', 'Sign out')}</span>
              </button>
            </div>
          </div>,
          document.body
        )}

      {/* Portaled Admin Login Modal (escapes header backdrop-filter containing block) */}
      <ModalShell
        open={modalOpen}
        onClose={handleCloseModal}
        zIndex={70}
        maxWidthClass="max-w-[392px]"
        shakeKey={shakeNonce}
        initialFocusRef={passwordSet ? inputRef : closeBtnRef}
        ariaLabel={t('管理员登录', 'Admin sign-in')}
        ariaLabelledBy="admin-login-title"
        header={modalHeader}
        footer={modalFooter}
      >
        <form id="admin-login-form" onSubmit={handleSubmit} className="space-y-4">
          {/* Optional contextual reason when opened from a locked action */}
          {modalReason && (
            <div className="squircle-control border border-[var(--border-subtle)] border-l-[2.5px] border-l-[var(--focus-ring)] bg-[var(--surface-sunken)] px-3 py-2 text-[12px] font-medium text-[var(--text-primary)]">
              {modalReason}
            </div>
          )}

          {/* Upfront password-not-set notice before the user tries submitting */}
          {!loading && !passwordSet && (
            <div
              role="status"
              className="squircle-control space-y-2 p-3 text-[12px]"
              style={{
                backgroundColor: 'var(--sem-warn-tint)',
                color: 'var(--sem-warn-text)',
                border: '1px solid var(--sem-warn-border)',
              }}
            >
              <div className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {t(
                    '尚未设置管理员密码：请先在 Raspberry Pi 5 终端执行以下命令完成初始化。',
                    'No admin password has been set yet. Run this command on Raspberry Pi 5 first:'
                  )}
                </span>
              </div>
              <code className="num-mono squircle-xs block overflow-x-auto bg-[var(--surface-card)] px-2.5 py-1.5 text-[11px] text-[var(--text-primary)]">
                python -m backend.main --set-admin-password
              </code>
              <button
                type="button"
                onClick={() => void handleRefreshPasswordStatus()}
                disabled={refreshingStatus}
                className="apple-press inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 text-[11px] font-semibold text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3 w-3 ${refreshingStatus ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{t('重新检测密码状态', 'Re-check status')}</span>
              </button>
            </div>
          )}

          {/* Static admin identity badge (replaces fake readOnly username input) */}
          <div className="squircle-control flex items-center justify-between gap-2 border border-[var(--border-subtle)] bg-[var(--surface-sunken)] px-3 py-2">
            <span className="text-[12px] font-medium text-[var(--text-secondary)]">
              {t('账号', 'Account')}
            </span>
            <div className="flex items-center gap-2">
              <span className="squircle-xs inline-flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2 py-0.5 text-[12px] font-semibold text-[var(--text-primary)]">
                <ShieldCheck
                  className="h-3.5 w-3.5 text-[var(--text-secondary)]"
                  strokeWidth={2}
                  aria-hidden="true"
                />
                <span className="num-mono">{displayName}</span>
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {t('内置管理员', 'Built-in')}
              </span>
            </div>
          </div>

          {/* Password input with visible focus-visible ring */}
          <div>
            <label
              htmlFor="admin-password-input"
              className="block text-[12px] font-medium text-[var(--text-secondary)]"
            >
              {t('管理员密码', 'Admin Password')}
            </label>
            <div className="relative mt-1.5">
              <input
                id="admin-password-input"
                ref={inputRef}
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (errorObj) setErrorObj(null);
                }}
                placeholder={t('请输入管理员密码', 'Enter admin password')}
                className="squircle-control h-10 w-full border border-[var(--border-strong)] bg-[var(--surface-card)] pl-3 pr-10 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--focus-ring)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)]/30"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                aria-label={
                  showPassword
                    ? t('隐藏密码', 'Hide password')
                    : t('显示密码', 'Show password')
                }
                className="apple-press absolute right-1.5 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-control)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)]"
              >
                {showPassword ? (
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
            </div>
          </div>

          {/* Localized error alert (preserves 429 retryAfter & never mislabels 500/network) */}
          {effectiveError && (
            <div
              role="alert"
              className="squircle-control flex items-start gap-2 px-3 py-2.5 text-[12px] font-medium"
              style={{
                backgroundColor: 'var(--sem-danger-tint)',
                color: 'var(--sem-danger-text)',
                border: '1px solid var(--sem-danger-border)',
              }}
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{localizeBackendError(effectiveError, locale)}</span>
            </div>
          )}
        </form>
      </ModalShell>
    </>
  );
});

export default AdminAuthButton;
