import { useEffect, useEffectEvent, useState } from 'react';
import { useFormContext } from 'react-hook-form';

import type { UpstreamEditorValues } from './data';
import { generatePkce } from './pkce';
import { api, callApi } from '../../api/client';
import type { UpstreamRecord } from '../../api/types';
import { fluentComponents } from '../../fluent';
import { useTranslation } from '../../i18n/translation';
import { errorMessage } from '../../lib/error-message';
import { ChoiceGroup } from '../ui/choice-group';
import { OutcomeMessageBar } from '../ui/outcome-message-bar';
import { qoderAuthorizationUrl, type QoderRegion } from '@floway-dev/provider-qoder/browser';

const { Button, Link, Text } = fluentComponents;

export function QoderLogin({ record, readOnly, onPatch }: {
  record: Extract<UpstreamRecord, { kind: 'qoder' }>;
  readOnly: boolean;
  onPatch: (patch: { config?: unknown; state?: unknown }, persisted?: boolean) => void;
}) {
  const { t } = useTranslation();
  const { getValues } = useFormContext<UpstreamEditorValues>();
  const [region, setRegion] = useState<QoderRegion>(record.config.region);
  const [error, setError] = useState('');
  const [login, setLogin] = useState<{ url: string; region: QoderRegion; nonce: string; verifier: string; expires: number } | null>(null);
  const complete = useEffectEvent(onPatch);
  const expired = useEffectEvent(() => setError(t('dashboard.upstreamEditor.qoder.expired')));
  const start = async () => {
    try {
      const { challenge, verifier } = await generatePkce();
      const nonce = crypto.randomUUID();
      setError('');
      // https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/auth-service.ts
      setLogin({ region, url: qoderAuthorizationUrl(region, challenge, nonce), nonce, verifier, expires: Date.now() + 300_000 });
    } catch (cause) {
      setError(errorMessage(cause));
    }
  };

  useEffect(() => {
    if (!login || readOnly) return;
    const abort = new AbortController();
    let timer: number;
    const poll = async () => {
      if (Date.now() >= login.expires) { expired(); setLogin(null); return; }
      const result = await callApi(() => api.api.upstreams.qoder.oauth['device-login'].poll.$post({
        json: { id: record.id, region: login.region, nonce: login.nonce, verifier: login.verifier, proxy_fallback_list: getValues('proxyFallbackList') },
      }, { init: { signal: abort.signal } }));
      if (abort.signal.aborted) return;
      if (result.error) { setError(result.error.message); setLogin(null); return; }
      if (result.data.status === 'complete') {
        setRegion(login.region);
        complete(result.data.patch, record.id !== '');
        setLogin(null);
        return;
      }
      timer = window.setTimeout(() => void poll(), 1000);
    };
    timer = window.setTimeout(() => void poll(), 1000);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [login, getValues, record.id, readOnly]);

  return <div className="grid gap-3">
    {record.config.userName && <Text>{record.config.userName}</Text>}
    <ChoiceGroup ariaLabel={t('dashboard.upstreamEditor.qoder.region')}
      items={[{ value: 'global', label: t('dashboard.upstreamEditor.qoder.global') }, { value: 'cn', label: t('dashboard.upstreamEditor.qoder.cn') }]}
      onChange={value => setRegion(value === 'cn' ? 'cn' : 'global')} readOnly={readOnly || login !== null} value={login?.region ?? region} />
    {!readOnly && (login
      ? <><Link href={login.url} target="_blank" rel="noopener noreferrer">{t('dashboard.upstreamEditor.qoder.authorize')}</Link>
          <Button onClick={() => setLogin(null)}>{t('common.cancel')}</Button></>
      : <Button onClick={() => void start()}>{t('dashboard.upstreamEditor.qoder.connect')}</Button>)}
    {error && <OutcomeMessageBar onDismiss={() => setError('')}>{error}</OutcomeMessageBar>}
  </div>;
}
