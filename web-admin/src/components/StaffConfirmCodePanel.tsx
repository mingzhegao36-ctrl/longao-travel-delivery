import { useEffect, useRef, useState } from 'react';
import type { StaffApi, StaffConfirmCode } from '@/lib/longao/staff-api';
import { field, panel, primaryButton, secondaryButton } from '@/components/BusinessUI';

export function StaffConfirmCodePanel({ api }: { api: StaffApi }) {
  const [requestId, setRequestId] = useState('');
  const [code, setCode] = useState<StaffConfirmCode>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const epoch = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    pending.current = false;
    setRequestId('');
    setCode(undefined);
    setError('');
    setBusy(false);
    const epochRef = epoch;
    return () => {
      epochRef.current++;
    };
  }, [api]);

  async function generate() {
    if (pending.current) return;
    setCode(undefined);
    setError('');
    const id = requestId.trim();
    if (id && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
      setError('请输入完整的36位UUID申请编号，或留空生成通用入口码。');
      return;
    }
    const generation = ++epoch.current;
    pending.current = true;
    setBusy(true);
    try {
      const result = await api.staffConfirmCode(id || undefined);
      if (generation === epoch.current) setCode(result);
    } catch (failure) {
      if (generation === epoch.current) {
        setError(failure instanceof Error ? failure.message : '生成失败，请稍后重试。');
      }
    } finally {
      if (generation === epoch.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <section className={panel + ' mb-6 max-w-xl space-y-4'}>
      <h2 className="text-xl font-semibold">员工身份确认码</h2>
      <p id="staff-code-help" className="text-sm leading-7 text-on-surface-variant">
        仅用于员工微信扫码直达确认页，不含本人确认凭证
      </p>
      <form className="space-y-4" aria-busy={busy} onSubmit={event => {
        event.preventDefault();
        void generate();
      }}>
        <label className="block space-y-2 text-sm" htmlFor="staff-code-request">
          <span>申请编号（可选）</span>
          <input
            id="staff-code-request"
            className={field}
            autoComplete="off"
            maxLength={36}
            disabled={busy}
            value={requestId}
            aria-describedby="staff-code-help staff-code-error"
            aria-invalid={!!error}
            onChange={event => {
              setRequestId(event.target.value);
              setCode(undefined);
              setError('');
            }}
          />
        </label>
        <p id="staff-code-error" role="alert" className="text-sm text-error">{error}</p>
        <button type="submit" className={primaryButton} disabled={busy}>
          {busy ? '正在生成…' : '生成确认小程序码'}
        </button>
      </form>
      {code && (
        <div className="space-y-4" role="status">
          <img
            src={code.imageDataUrl}
            alt="员工身份确认小程序码"
            width={280}
            height={280}
            className="h-auto max-w-full rounded-lg bg-white"
          />
          <p className="text-sm text-on-surface-variant">
            已生成，可用员工微信扫码。版本：{code.envVersion}
          </p>
          <a className={secondaryButton} href={code.imageDataUrl} download="staff-confirm.png">
            下载图片
          </a>
        </div>
      )}
    </section>
  );
}
