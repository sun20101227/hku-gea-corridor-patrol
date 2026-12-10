import { useEffect, useRef, useState } from 'react';
import { BellRing, CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { useLocale } from '../../i18n';
import { postRecheckConfig, postTestNotification } from '../../services/api';
import type { OperatorMessage, RecheckStatus } from '../../types/sentinel';

const INTERVALS = [0, 60, 120, 300, 600, 1800];

function intervalLabel(sec: number, t: (zh: string, en: string) => string): string {
  if (sec <= 0) return t('关闭', 'Off');
  if (sec < 60) return t(`${sec} 秒`, `${sec} s`);
  return t(`${Math.round(sec / 60)} 分钟`, `${Math.round(sec / 60)} min`);
}

function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/**
 * Auto-recheck settings + the operator message list. New messages also pop a
 * browser notification (when allowed) and a toast, so "still not cleared"
 * reaches whoever has the console open.
 */
export function RecheckPanel({ recheck, messages }: { recheck?: RecheckStatus; messages: OperatorMessage[] }) {
  const { t, locale } = useLocale();
  const { isWriteLocked, openSignIn } = useAuth();
  const [webhook, setWebhook] = useState('');
  const [editingHook, setEditingHook] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<OperatorMessage | null>(null);
  const lastIdRef = useRef<number | null>(null);
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission | 'unsupported'>(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission
  );

  // Pop new messages (skip the backlog present when the page opened).
  useEffect(() => {
    const newest = messages[0];
    if (!newest) return;
    if (lastIdRef.current === null) {
      lastIdRef.current = newest.id;
      return;
    }
    if (newest.id <= lastIdRef.current) return;
    lastIdRef.current = newest.id;
    setToast(newest);
    const text = locale === 'zh' ? newest.text_zh : newest.text_en;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(t('楼道巡查提醒', 'Corridor patrol'), { body: text, tag: `sentinel-${newest.id}` });
      } catch {
        /* some browsers only allow notifications from a service worker */
      }
    }
    const timer = window.setTimeout(() => setToast(null), 12000);
    return () => window.clearTimeout(timer);
  }, [messages, locale, t]);

  const guard = (fn: () => Promise<void>) => async () => {
    if (isWriteLocked) return openSignIn();
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const after = recheck?.after_sec ?? 0;
  const result = recheck?.last?.result;

  return (
    <div className="space-y-2.5 rounded-[12px] border border-[var(--border-subtle)] px-3.5 py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-primary)]">
            <RotateCcw className="h-4 w-4" />
            {t('自动复查', 'Auto-recheck')}
            {recheck?.active && (
              <span className="rounded-full bg-[#FF9500]/15 px-2 py-0.5 text-[10.5px] font-semibold text-[#C26A00]">
                {t(`正在复查 ${recheck.spot_id}`, `Rechecking ${recheck.spot_id}`)}
              </span>
            )}
          </div>
          <div className="text-[11px] text-[var(--text-tertiary)]">
            {t(
              '清理列表里的物品超过设定时间没再看到，云台会自动回去看：已移走就从列表删除，还在就发提醒。',
              'Items not seen for this long are rechecked: removed ones leave the list, the rest trigger a message.'
            )}
          </div>
        </div>
        <select
          aria-label={t('复查间隔', 'Recheck interval')}
          className="shrink-0 rounded-[8px] border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-[12.5px] text-[var(--text-primary)]"
          value={INTERVALS.includes(after) ? after : 'custom'}
          disabled={busy}
          onChange={(e) => void guard(() => postRecheckConfig({ after_sec: Number(e.target.value) }).then(() => undefined))()}
        >
          {!INTERVALS.includes(after) && <option value="custom">{intervalLabel(after, t)}</option>}
          {INTERVALS.map((s) => (
            <option key={s} value={s}>
              {intervalLabel(s, t)}
            </option>
          ))}
        </select>
      </div>

      {result && recheck?.last && (
        <div className="text-[11.5px] text-[var(--text-secondary)]">
          {t('上次复查：', 'Last recheck: ')}
          {recheck.last.spot_id} · {clock(recheck.last.at)} ·{' '}
          {result === 'removed'
            ? t('已移走', 'removed')
            : result === 'still_there'
              ? t('仍未清理', 'still there')
              : result === 'partly_removed'
                ? t('部分已移走', 'partly removed')
                : t('看不清，稍后再试', 'unreadable, will retry')}
        </div>
      )}

      {/* message channels */}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]">
        <span className="font-semibold text-[var(--text-primary)]">{t('提醒发到：', 'Send to:')}</span>
        <span className="text-[var(--text-secondary)]">{t('本页面', 'this page')}</span>
        {notifyPerm !== 'unsupported' && (
          <button
            type="button"
            className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-secondary)]"
            onClick={() => void Notification.requestPermission().then(setNotifyPerm)}
            disabled={notifyPerm === 'granted'}
          >
            {notifyPerm === 'granted' ? t('✓ 浏览器通知', '✓ Browser alerts') : t('开启浏览器通知', 'Enable browser alerts')}
          </button>
        )}
        <button
          type="button"
          className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-secondary)]"
          onClick={() => setEditingHook((v) => !v)}
        >
          {recheck?.webhook_set
            ? t(`✓ 群机器人（${recheck.webhook_host}）`, `✓ Group bot (${recheck.webhook_host})`)
            : t('+ 企业微信 / 钉钉 / 飞书群机器人', '+ WeCom / DingTalk / Feishu bot')}
        </button>
        <button
          type="button"
          className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[var(--text-secondary)]"
          disabled={busy}
          onClick={() => void guard(() => postTestNotification().then(() => undefined))()}
        >
          {t('发一条测试', 'Send a test')}
        </button>
      </div>
      {recheck?.webhook_error && (
        <div className="text-[11px] text-[#FF3B30]">
          {t(`群机器人发送失败：${recheck.webhook_error}`, `Bot delivery failed: ${recheck.webhook_error}`)}
        </div>
      )}
      {editingHook && (
        <div className="space-y-1.5">
          <input
            type="url"
            className="w-full rounded-[8px] border border-[var(--border-subtle)] bg-transparent px-2 py-1.5 text-[12px] text-[var(--text-primary)]"
            placeholder={t('粘贴群机器人的 Webhook 地址（https://…），留空并保存 = 取消', 'Paste the bot webhook URL (https://…); save empty to remove')}
            value={webhook}
            onChange={(e) => setWebhook(e.target.value)}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10.5px] text-[var(--text-tertiary)]">
              {t('在群设置 → 群机器人 → 添加自定义机器人，复制它的地址。', 'Group settings → bots → add a custom bot, copy its URL.')}
            </span>
            <button
              type="button"
              className="shrink-0 rounded-full bg-[var(--accent,#0071E3)] px-3 py-1 text-[12px] font-semibold text-white"
              disabled={busy}
              onClick={() =>
                void guard(async () => {
                  await postRecheckConfig({ webhook_url: webhook.trim() });
                  setEditingHook(false);
                  setWebhook('');
                })()
              }
            >
              {t('保存', 'Save')}
            </button>
          </div>
        </div>
      )}

      {/* message list */}
      {messages.length > 0 && (
        <ul className="max-h-48 space-y-1 overflow-y-auto border-t border-[var(--border-subtle)] pt-2">
          {messages.slice(0, 10).map((m) => (
            <li key={m.id} className="flex gap-2 text-[11.5px] leading-snug">
              {m.kind === 'still_there' ? (
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#FF9500]" />
              ) : m.kind === 'removed' ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#34C759]" />
              ) : (
                <BellRing className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--text-tertiary)]" />
              )}
              <span className="num-mono shrink-0 text-[var(--text-tertiary)]">{clock(m.at)}</span>
              <span className="text-[var(--text-secondary)]">{locale === 'zh' ? m.text_zh : m.text_en}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <div className="text-[11.5px] text-[#FF3B30]">{error}</div>}

      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-[900] flex max-w-[min(380px,90vw)] items-start gap-2 rounded-[14px] bg-[var(--surface-elevated,#1C1C1E)] px-4 py-3 text-[12.5px] text-white shadow-2xl"
          style={{ background: toast.kind === 'still_there' ? '#C26A00' : toast.kind === 'removed' ? '#248A3D' : '#1C1C1E' }}
        >
          <BellRing className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="flex-1">{locale === 'zh' ? toast.text_zh : toast.text_en}</span>
          <button type="button" className="ml-1 opacity-80" onClick={() => setToast(null)} aria-label={t('关闭', 'Close')}>
            ×
          </button>
        </div>
      )}
    </div>
  );
}
