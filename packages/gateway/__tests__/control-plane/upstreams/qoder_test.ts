import { expect, test } from 'vitest';

import { MOCKED_FETCH_EGRESS, requestApp, setupAppTest, sseOpenAIResponsesResponse } from '../../test-utils/app.ts';
import { withMockedFetch } from '@floway-dev/test-utils';

const pollBody = { id: '', region: 'global', nonce: crypto.randomUUID(), verifier: 'a'.repeat(43), proxy_fallback_list: MOCKED_FETCH_EGRESS };
const pollPath = '/api/upstreams/qoder/oauth/device-login/poll';

test('authorizes a Qoder account, restores its grant from backup and routes Chat Completions through Responses', async () => {
  const { repo, adminSession, apiKey } = await setupAppTest();
  await repo.upstreams.deleteAll();
  const admin = (path: string, body?: unknown) => requestApp(path, {
    headers: { 'x-floway-session': adminSession, 'content-type': 'application/json' },
    ...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
  });
  const token = 'test-device-token';
  let polls = 0;
  let generations = 0;
  await withMockedFetch(async request => {
    const url = new URL(request.url);
    expect(url.origin).toBe('https://api.qoder.sh');
    expect(request.headers.get('x-qoder-region')).toBe('2');
    if (url.pathname === '/api/v1/deviceToken/poll') {
      expect(url.searchParams.get('verifier')).toBe(pollBody.verifier);
      return ++polls === 1 ? new Response(null, { status: 404 }) : Response.json({ token, refresh_token: 'test-refresh', expires_in: 3600 });
    }
    expect(request.headers.get('authorization')).toBe(`Bearer ${token}`);
    if (url.pathname === '/api/v1/userinfo') return Response.json({ uid: 'user-1', nick_name: 'Account' });
    if (url.pathname === '/qsvr/api/v3/model/list') return Response.json({ qcode: [{ key: 'future-qoder' }] });
    expect(url.pathname).toBe('/qsvr/api/v1/responses');
    expect(await request.json()).toMatchObject({ model: 'future-qoder', stream: true, store: false, metadata: { session_type: 'qcode' } });
    generations++;
    return sseOpenAIResponsesResponse({
      id: 'resp_test', object: 'response', status: 'completed', created_at: 1, model: 'future-qoder',
      output: [{ type: 'message', id: 'msg_test', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'pong', annotations: [] }] }],
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    });
  }, async () => {
    const denied = await requestApp(pollPath, { method: 'POST', headers: { authorization: `Bearer ${apiKey.key}`, 'content-type': 'application/json' }, body: JSON.stringify(pollBody) });
    expect(denied.status).toBe(403);
    expect(polls).toBe(0);
    expect(await (await admin(pollPath, pollBody)).json()).toEqual({ status: 'pending' });
    const { patch } = await (await admin(pollPath, pollBody)).json();
    expect(patch.config).toEqual({ region: 'global', userId: 'user-1', userName: 'Account' });
    expect(patch.state).toMatchObject({ accessToken: token, refreshToken: 'test-refresh' });
    const created = await admin('/api/upstreams', { ...patch, kind: 'qoder', hue: 135, name: 'Qoder', enabled: true, proxy_fallback_list: MOCKED_FETCH_EGRESS });
    expect(created.status).toBe(201);
    const json = await created.json();
    expect(json.state).toEqual({ expiresAt: patch.state.expiresAt });
    const { version, data } = await (await admin('/api/export')).json();
    expect(data.upstreams[0].state).toEqual(patch.state);
    await repo.upstreams.deleteAll();
    expect((await admin('/api/import', { version, data, mode: 'merge' })).status).toBe(200);
    expect((await repo.upstreams.getById(json.id))?.state).toEqual(patch.state);
    const catalog = await admin(`/api/upstreams/${json.id}/list-models`, {});
    expect(await catalog.json()).toMatchObject({ data: [{ upstreamModelId: 'future-qoder' }] });
    const chat = await requestApp('/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${apiKey.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'future-qoder', messages: [{ role: 'user', content: 'ping' }] }),
    });
    expect(await chat.json()).toMatchObject({ choices: [{ message: { content: 'pong' } }] });
    expect(generations).toBe(1);
    const reconnected = await admin(pollPath, { ...pollBody, id: json.id });
    expect(reconnected.status).toBe(200);
    const { patch: savedPatch } = await reconnected.json();
    expect(savedPatch.state).toEqual({ expiresAt: expect.any(Number) });
    expect((await repo.upstreams.getById(json.id))?.state).toMatchObject({ accessToken: token, refreshToken: 'test-refresh' });
  });
});
