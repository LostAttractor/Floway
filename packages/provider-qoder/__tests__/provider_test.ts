import { expect, test } from 'vitest';

import { qoderProviderModule } from '../src/index.ts';
import { qoderModels } from '../src/models.ts';
import { qoderAuthorizationUrl } from '../src/regions.ts';
import { qoderResponsesBody } from '../src/responses.ts';
import { initProviderRepo, type UpstreamRecord } from '@floway-dev/provider';
import { noopUpstreamCallOptions, sseResponse, stubProviderModel, testFetcher, withMockedFetch } from '@floway-dev/test-utils';

const record = (): UpstreamRecord & { configVersion: number } => ({
  id: 'up_qoder', kind: 'qoder', name: 'Qoder', enabled: true, hue: 42, configVersion: 1,
  createdAt: '', updatedAt: '', usageRefreshIntervalMinutes: 0, sortOrder: 0, flagOverrides: {}, disabledPublicModelIds: [],
  proxyFallbackList: [], modelPrefix: null, serviceTierPolicy: null, modelsCache: null,
  config: { region: 'cn', userId: 'test-user', userName: 'Test user' },
  state: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3600_000 },
});

test('lists enabled account models and sends a stateless Responses stream to the same region', async () => {
  const provider = qoderProviderModule.create(record());
  const urls: string[] = [];
  await withMockedFetch(async request => {
    urls.push(request.url);
    expect(request.headers.get('authorization')).toBe('Bearer test-access');
    expect(request.headers.has('x-qoder-region')).toBe(false);
    expect(request.headers.get('cosy-clienttype')).toBe('13');
    expect(request.headers.get('x-request-id')).toBeTruthy();
    if (request.method === 'GET') return Response.json({
      qcode: [
        { key: 'hidden', enable: false }, null, {
          key: 'future-model', is_vl: true, max_input_tokens: 180_000, default_context_window: 200_000, max_output_tokens: 2000,
          context_config: { long: { token_count: 1_000_000 }, standard: { token_count: 200_000, is_default: true }, medium: { token_count: 400_000 } },
          is_reasoning: true, thinking_config: { disabled: {}, enabled: { efforts: { future: { is_default: true } } } },
        },
      ],
    });
    expect(request.headers.get('x-session-id')).toBe('session');
    expect(request.headers.get('x-request-set-id')).toBeTruthy();
    expect(await request.json()).toEqual({
      model: 'future-model', stream: true, store: false, service_tier: 'future-tier', metadata: { context_length: '1000000', session_type: 'qcode', note: 'keep' }, reasoning: { effort: 'future' },
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ping' }] }],
      tools: [{ type: 'function', name: 'lookup', parameters: {} }], parallel_tool_calls: false, include: ['reasoning.encrypted_content'],
    });
    return sseResponse('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","item_id":"item","output_index":0,"content_index":0,"delta":"pong"}\n\ndata: [DONE]\n\n');
  }, async () => {
    const models = await provider.instance.getProvidedModels(testFetcher);
    expect(models).toHaveLength(1);
    const [model] = models;
    expect(model).toMatchObject({ id: 'future-model', endpoints: { openaiResponses: {} }, limits: { max_context_window_tokens: 1_000_000, max_output_tokens: 2000 }, chat: { modalities: { input: ['text', 'image'] }, reasoning: { effort: { supported: ['none', 'future'], default: 'future' } } } });
    expect(Object.keys(model.endpoints)).toEqual(['openaiResponses']);
    const stream = await provider.instance.callOpenAIResponses(model, {
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ping', prompt_cache_breakpoint: { mode: 'explicit' } }] }],
      service_tier: 'future-tier', metadata: { session_type: 'override', note: 'keep' }, reasoning: { effort: 'future', summary: 'auto' },
      tools: [{ type: 'function', name: 'lookup', parameters: {} }], temperature: 1, truncation: 'auto', include: ['future', 'reasoning.encrypted_content'],
      text: { verbosity: 'high' }, parallel_tool_calls: true,
    }, 'generate', undefined, noopUpstreamCallOptions({ headers: new Headers({ 'x-session-id': 'session' }) }));
    if (!stream.ok || stream.action !== 'generate') throw new Error('Expected a Qoder Responses stream');
    const frames = [];
    for await (const frame of stream.events) frames.push(frame);
    expect(frames).toContainEqual(expect.objectContaining({ type: 'event', event: expect.objectContaining({ delta: 'pong' }) }));
  });
  expect(urls).toEqual(['https://gateway.qoder.com.cn/qsvr/api/v3/model/list?categories=qcode', 'https://gateway.qoder.com.cn/qsvr/api/v1/responses?AgentId=agent_common']);
});

test('selects only declared context tiers and preserves an explicit Responses selection', () => {
  const models = qoderModels({
    qcode: [
      { key: 'selectable', context_config: { small: { token_count: 32_000 }, large: { token_count: 96_000 }, invalid: { token_count: 1_000_000.5 } } },
      { key: 'default-only', default_context_window: 80_000, max_input_tokens: 70_000 },
      { key: 'input-only', context_config: { invalid: { token_count: -1 } }, max_input_tokens: 64_000 },
    ],
  }, new Set());
  if (!models) throw new Error('Expected a Qoder catalog');
  expect(models.map(model => model.limits.max_context_window_tokens)).toEqual([96_000, 80_000, 64_000]);
  expect(models.map(model => qoderResponsesBody(model, { input: [] }).metadata)).toEqual([
    { session_type: 'qcode', context_length: '96000' }, { session_type: 'qcode' }, { session_type: 'qcode' },
  ]);
  expect(qoderResponsesBody(models[0], { input: [], metadata: { context_length: '32000' } }).metadata)
    .toEqual({ session_type: 'qcode', context_length: '32000' });
});

test('retries concurrent 401s with one durable rotation and preserves the final upstream error', async () => {
  const saved = record();
  saved.config = { region: 'global', userId: 'user', userName: 'User' };
  initProviderRepo(() => ({
    recordUpstreamMetric: async () => {},
    upstreams: { getById: async () => saved, saveState: async (_, mutate) => { saved.state = mutate(saved.state, saved.configVersion); } },
  }));
  const provider = qoderProviderModule.create(saved);
  let refreshes = 0;
  let calls = 0;
  await withMockedFetch(async request => {
    expect(request.headers.get('x-qoder-region')).toBe('2');
    expect(new URL(request.url).origin).toBe('https://api.qoder.sh');
    if (request.url.endsWith('/refresh')) {
      expect(await request.json()).toEqual({ refresh_token: 'test-refresh' });
      refreshes++;
      return Response.json({ device_token: 'new-access', refresh_token: 'rotated', expires_in: 7200 });
    }
    calls++;
    if (request.headers.get('authorization') === 'Bearer test-access') return new Response(null, { status: 401 });
    expect(request.headers.get('authorization')).toBe('Bearer new-access');
    return new Response('quota', { status: 429, headers: { 'retry-after': '17' } });
  }, async () => {
    const call = () => provider.instance.callOpenAIResponses(stubProviderModel(), { input: [] }, 'generate', undefined, noopUpstreamCallOptions());
    for (const result of await Promise.all([call(), call()])) {
      if (result.ok) throw new Error('Expected a quota error');
      expect(result.http.status).toBe(429);
      expect(result.http.headers.get('retry-after')).toBe('17');
      expect(await result.http.text()).toBe('quota');
    }
  });
  expect(calls).toBe(4);
  expect(refreshes).toBe(1);
  expect(saved.state).toMatchObject({ accessToken: 'new-access', refreshToken: 'rotated' });
});

test('device authorization sends the PKCE challenge to the selected website', () => {
  const url = new URL(qoderAuthorizationUrl('cn', 'challenge', 'nonce'));
  expect(url.origin + url.pathname).toBe('https://qoder.cn/device/selectAccounts');
  expect(Object.fromEntries(url.searchParams)).toMatchObject({ challenge: 'challenge', challenge_method: 'S256', nonce: 'nonce', sourceType: 'QwenCode' });
  expect(url.searchParams.has('verifier')).toBe(false);
});

test('advertises upstream effort levels when the catalog omits a default', () => {
  const models = qoderModels({ qcode: [{ key: 'new-model', is_reasoning: true, thinking_config: { enabled: { efforts: { low: {}, medium: {}, high: {} } } } }] }, new Set());
  expect(models?.[0]?.chat?.reasoning?.effort).toEqual({ supported: ['low', 'medium', 'high'], default: 'medium' });
});

test('releases a rejected refresh and returns the original 401 with its body', async () => {
  const saved = record();
  const initialState = structuredClone(saved.state);
  initProviderRepo(() => ({
    recordUpstreamMetric: async () => {},
    upstreams: { getById: async () => saved, saveState: async (_, mutate) => { saved.state = mutate(saved.state, saved.configVersion); } },
  }));
  const provider = qoderProviderModule.create(saved);
  let refreshed = false;
  await withMockedFetch(async request => {
    if (request.url.endsWith('/refresh')) {
      refreshed = true;
      return new Response(null, { status: 400 });
    }
    return new Response('reconnect', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
  }, async () => {
    const result = await provider.instance.callOpenAIResponses(stubProviderModel(), { input: [] }, 'generate', undefined, noopUpstreamCallOptions());
    if (result.ok) throw new Error('Expected a Qoder authentication error');
    expect(result.http.status).toBe(401);
    expect(result.http.headers.get('www-authenticate')).toBe('Bearer');
    expect(await result.http.text()).toBe('reconnect');
  });
  expect(refreshed).toBe(true);
  expect(saved.state).toEqual(initialState);
});
