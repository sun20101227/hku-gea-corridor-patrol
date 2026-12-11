import { useCallback, useEffect, useState } from 'react';
import { Cpu, Zap } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { getCompute, postCompute, type ComputePrefer, type ComputeState } from '../../services/api';

const POLL_MS = 3000;

/**
 * Where detection is running right now (Raspberry Pi CPU vs Orange Pi NPU), in a
 * deliberately eye-catching banner, plus a manual choice when both are present.
 */
export function ComputeDevicePanel() {
  const { t } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [state, setState] = useState<ComputeState | null>(null);
  const [busy, setBusy] = useState<ComputePrefer | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await getCompute());
    } catch {
      /* simulator / offline: keep the last state */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = window.setInterval(() => {
      if (!document.hidden) void refresh();
    }, POLL_MS);
    return () => window.clearInterval(id);
  }, [refresh]);

  if (!state) return null;

  const onOpi = state.running_on === 'orangepi';
  const viaText = state.via === 'usb' ? t('USB 线', 'USB') : state.via === 'wifi' ? 'Wi-Fi' : '';
  const choose = async (prefer: ComputePrefer) => {
    if (isWriteLocked) return openSignIn();
    if (prefer === state.prefer) return;
    setError(null);
    setBusy(prefer);
    try {
      setState(await postCompute(prefer));
      window.setTimeout(() => void refresh(), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const usbOk = state.routes.some((r) => r.via === 'usb' && r.ok);
  const wifiOk = state.routes.some((r) => r.via === 'wifi' && r.ok);
  const options: { id: ComputePrefer; zh: string; en: string; enabled: boolean; hint?: string }[] = [
    { id: 'auto', zh: '自动', en: 'Auto', enabled: true },
    { id: 'cpu', zh: '树莓派', en: 'Raspberry Pi', enabled: true },
    { id: 'usb', zh: '香橙派·USB', en: 'Orange Pi·USB', enabled: usbOk, hint: t('USB 线未连接', 'USB not connected') },
    { id: 'wifi', zh: '香橙派·Wi-Fi', en: 'Orange Pi·Wi-Fi', enabled: wifiOk, hint: t('Wi-Fi 上找不到香橙派', 'Orange Pi not found on Wi-Fi') },
  ];
  const showPicker = state.configured && state.orangepi_present;

  return (
    <div className="border-t border-[var(--border-subtle)] pt-3">
      {/* The banner: colour carries the device, the dot pulses while it runs. */}
      <div
        className="relative overflow-hidden rounded-[12px] px-3 py-2.5 text-white shadow-[0_6px_18px_-8px_rgba(0,0,0,0.45)]"
        style={{
          background: onOpi
            ? 'linear-gradient(135deg, #FF8A00 0%, #FF5E3A 100%)'
            : 'linear-gradient(135deg, #C51A4A 0%, #8E1238 100%)',
        }}
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-white" />
          </span>
          {onOpi ? <Zap className="h-4 w-4 shrink-0" /> : <Cpu className="h-4 w-4 shrink-0" />}
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium uppercase tracking-wide opacity-85">
              {t('当前推理设备', 'Inference running on')}
            </div>
            <div className="text-[16px] font-bold leading-tight">
              {onOpi ? t('香橙派 NPU', 'Orange Pi NPU') : t('树莓派 CPU', 'Raspberry Pi CPU')}
            </div>
          </div>
          <div className="text-right text-[11px] tabular-nums opacity-90">
            {onOpi ? (
              <>
                <div>{viaText}</div>
                {state.remote_ms != null && <div>{Math.round(state.remote_ms)} ms</div>}
              </>
            ) : state.prefer === 'cpu' ? (
              <div>{t('手动指定', 'Pinned')}</div>
            ) : state.orangepi_present ? (
              <div>{t('香橙派无对应模型', 'No matching model on Orange Pi')}</div>
            ) : (
              <div>{t('未连香橙派', 'No Orange Pi')}</div>
            )}
          </div>
        </div>
      </div>

      {showPicker && (
        <div className="mt-2">
          <div className="mb-1 text-[11px] text-[var(--text-tertiary)]">
            {t('两台设备都在线，可以手动指定：', 'Both devices are online; pick one:')}
          </div>
          <div
            className="grid grid-cols-4 gap-1 rounded-[10px] border border-[var(--border-subtle)] p-1"
            role="radiogroup"
            aria-label={t('推理设备', 'Inference device')}
          >
            {options.map((o) => {
              const on = (busy ?? state.prefer) === o.id;
              return (
                <button
                  key={o.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={!o.enabled || Boolean(busy)}
                  title={!o.enabled ? o.hint : undefined}
                  onClick={() => void choose(o.id)}
                  className={`rounded-[7px] px-1 py-1.5 text-[11.5px] font-semibold transition-colors disabled:opacity-40 ${
                    on
                      ? 'bg-[var(--text-primary)] text-[var(--surface-1,#fff)] shadow-sm'
                      : 'text-[var(--text-secondary)] hover:bg-[var(--surface-2,rgba(0,0,0,0.05))]'
                  }`}
                >
                  {t(o.zh, o.en)}
                </button>
              );
            })}
          </div>
          <div className="mt-1 text-[11px] text-[var(--text-tertiary)]">
            {state.prefer === 'auto'
              ? t('自动：优先香橙派 USB，其次 Wi-Fi，都不通时用树莓派。', 'Auto: Orange Pi over USB, then Wi-Fi, else the Pi.')
              : state.prefer === 'cpu'
                ? t('已固定在树莓派上计算（较慢，但不依赖香橙派）。', 'Pinned to the Pi CPU (slower, no Orange Pi needed).')
                : t('已固定香橙派；这条线断开时会临时退回树莓派。', 'Pinned to the Orange Pi; falls back to the Pi if that link drops.')}
          </div>
        </div>
      )}
      {error && <div className="mt-1 text-[11.5px] text-[#FF3B30]">{error}</div>}
    </div>
  );
}
