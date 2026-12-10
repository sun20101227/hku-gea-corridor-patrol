import { Lock, LogOut, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useLocale } from '../i18n';
import {
  ApiError,
  AUTH_CHANGED_EVENT,
  AUTH_REQUIRED_EVENT,
  fetchAuthMe,
  postLogin,
  postLogout,
  type AuthInfo,
} from '../services/api';

/**
 * Admin sign-in pill for the top bar. Viewing stays public; every control action
 * (patrol, gimbal, thresholds, references, cleanup review) needs the admin login.
 * A 401 from any control request opens the dialog automatically.
 */
export function AdminAuthButton({ enabled }: { enabled: boolean }) {
  const { t } = useLocale();
  const [info, setInfo] = useState<AuthInfo | null>(null);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const refresh = useCallback(() => {
    if (!enabled) return;
    fetchAuthMe()
      .then(setInfo)
      .catch(() => setInfo(null));
  }, [enabled]);

  useEffect(() => {
    refresh();
    const onRequired = () => {
      setError(null);
      setOpen(true);
      refresh();
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, onRequired);
    window.addEventListener(AUTH_CHANGED_EVENT, refresh);
    return () => {
      window.removeEventListener(AUTH_REQUIRED_EVENT, onRequired);
      window.removeEventListener(AUTH_CHANGED_EVENT, refresh);
    };
  }, [refresh]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  if (!enabled || !info || !info.auth_enabled) return null;

  const signedIn = info.authenticated;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await postLogin('admin', password);
      setPassword('');
      setOpen(false);
    } catch (err) {
      const code = err instanceof ApiError ? err.message : 'error';
      setError(
        code === 'rate_limited'
          ? t('尝试次数过多，请稍后再试', 'Too many attempts — try again shortly')
          : code === 'password_not_set'
            ? t(
                '尚未设置管理员密码：在树莓派上运行 python -m backend.main --set-admin-password',
                'No admin password yet: run python -m backend.main --set-admin-password on the Pi',
              )
            : t('用户名或密码错误', 'Wrong username or password'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => (signedIn ? void postLogout() : setOpen(true))}
        className="apple-press hairline-border inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-control)] px-3 text-[11px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
        title={
          signedIn
            ? t('已以管理员登录，点击退出', 'Signed in as admin — click to sign out')
            : t('只读模式：登录后才能控制云台与巡检', 'Read-only: sign in to control the gimbal and patrol')
        }
      >
        {signedIn ? <ShieldCheck size={13} /> : <Lock size={13} />}
        <span className="hidden whitespace-nowrap sm:inline">
          {signedIn ? t('管理员', 'Admin') : t('登录', 'Sign in')}
        </span>
        {signedIn && <LogOut size={12} aria-hidden="true" />}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-login-title"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
        >
          <form
            onSubmit={submit}
            className="glass-panel w-full max-w-[340px] rounded-2xl bg-[var(--bg-elevated)] p-5 shadow-xl"
          >
            <h2 id="admin-login-title" className="text-[15px] font-semibold text-[var(--text-primary)]">
              {t('管理员登录', 'Admin sign-in')}
            </h2>
            <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
              {t(
                '控制巡检、云台、阈值和参考图需要管理员账号。',
                'Controlling patrol, gimbal, thresholds and references requires the admin account.',
              )}
            </p>
            <label className="mt-4 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {t('用户名', 'Username')}
              <input
                value="admin"
                readOnly
                className="mt-1 h-9 w-full rounded-lg bg-[var(--bg-control)] px-3 text-[13px] text-[var(--text-primary)]"
              />
            </label>
            <label className="mt-3 block text-[11.5px] font-medium text-[var(--text-secondary)]">
              {t('密码', 'Password')}
              <input
                ref={inputRef}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg bg-[var(--bg-control)] px-3 text-[13px] text-[var(--text-primary)]"
              />
            </label>
            {error && (
              <p role="alert" className="mt-3 text-[12px] font-medium text-[var(--accent-danger)]">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="apple-press h-9 cursor-pointer rounded-full px-4 text-[12.5px] font-medium text-[var(--text-secondary)]"
              >
                {t('取消', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={busy || password.length === 0}
                className="apple-press h-9 cursor-pointer rounded-full bg-[var(--accent-brand)] px-4 text-[12.5px] font-semibold text-white disabled:opacity-50"
              >
                {busy ? t('登录中…', 'Signing in…') : t('登录', 'Sign in')}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
