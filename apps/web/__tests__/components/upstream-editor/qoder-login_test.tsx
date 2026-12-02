import { fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

import { ProviderConfigHarness } from './provider-config-harness';
import { i18n } from '../../../src/i18n';
import { upstreamRecord } from '../../api/upstream-fixture';
import { renderInApp } from '../../render';
import { advance, settle } from '../../settle';

vi.mock('../../../src/components/upstream-editor/pkce', () => ({
  generatePkce: async () => ({ challenge: 'public-challenge', verifier: 'private-verifier' }),
}));

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

test('opens the selected regional device link, keeps the verifier in the poll and stops on completion', async () => {
  vi.useFakeTimers();
  const bodies: { id: string; nonce: string; region: string; verifier: string }[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    expect(new URL(request.url).pathname).toBe('/api/upstreams/qoder/oauth/device-login/poll');
    bodies.push(await request.json());
    return Response.json(bodies.length === 1 ? { status: 'pending' } : { status: 'complete', patch: { config: { region: 'cn', userId: 'u', userName: 'User' }, state: { expiresAt: 1 } } });
  });
  const record = upstreamRecord('', { kind: 'qoder', config: { region: 'global', userId: '', userName: '' }, state: null });
  renderInApp(<ProviderConfigHarness record={record} />);
  fireEvent.click(screen.getByRole('radio', { name: i18n.t('dashboard.upstreamEditor.qoder.cn') }));
  fireEvent.click(screen.getByRole('button', { name: i18n.t('dashboard.upstreamEditor.qoder.connect') }));
  await settle();
  const url = new URL(screen.getByRole('link').getAttribute('href')!);
  expect(url.origin).toBe('https://qoder.cn');
  expect(url.searchParams.get('challenge')).toBe('public-challenge');
  expect(url.searchParams.has('verifier')).toBe(false);
  await advance(1000);
  await advance(1000);
  await advance(3000);
  expect(bodies).toHaveLength(2);
  expect(bodies[0]).toMatchObject({ id: '', region: 'cn', nonce: url.searchParams.get('nonce'), verifier: 'private-verifier' });
  expect(screen.queryByRole('link')).toBeNull();
});
