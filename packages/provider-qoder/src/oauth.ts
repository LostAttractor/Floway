import { readQoderCredential, type QoderConfig, type QoderCredential } from './account.ts';
import { qoderOrigins, qoderRegionHeaders, type QoderRegion } from './regions.ts';
import { isRecord, nonEmptyStringField, type Fetcher } from '@floway-dev/provider';

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/oauth-client.ts
const expiresAt = (body: Record<string, unknown>): number => {
  if (typeof body.expires_at === 'string' || typeof body.expires_at === 'number') {
    const n = Number(body.expires_at);
    if (Number.isFinite(n) && n > 1e9) return n > 1e12 ? n : n * 1000;
    const date = Date.parse(String(body.expires_at));
    if (Number.isFinite(date)) return date;
  }
  const seconds = body.expires_in;
  if (seconds !== undefined && (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0)) throw new Error('Invalid Qoder token lifetime');
  return Date.now() + (seconds ?? 30 * 24 * 60 * 60) * 1000;
};

const readOAuthResponse = async (response: Response): Promise<Record<string, unknown>> => {
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Qoder OAuth returned HTTP ${response.status}`);
  }
  const data: unknown = await response.json();
  if (!isRecord(data)) throw new TypeError('Malformed Qoder OAuth response');
  return data;
};

export const pollQoderLogin = async (
  region: QoderRegion, nonce: string, verifier: string, fetcher: Fetcher, signal: AbortSignal,
): Promise<{ config: QoderConfig; state: QoderCredential } | null> => {
  const origin = qoderOrigins[region].api;
  const headers = { ...qoderRegionHeaders(region), accept: 'application/json' };
  const query = new URLSearchParams({ nonce, verifier, challenge_method: 'S256' });
  const response = await fetcher(`${origin}/api/v1/deviceToken/poll?${query}`, { headers, signal });
  if (response.status === 404) {
    await response.body?.cancel();
    return null;
  }
  const body = await readOAuthResponse(response);
  if (body.token == null || body.token === '') return null;
  const state = readQoderCredential({ accessToken: body.token, refreshToken: body.refresh_token, expiresAt: expiresAt(body) });
  let id = body.user_id;
  let name = body.user_name;
  if (!id) {
    const user = await readOAuthResponse(await fetcher(`${origin}/api/v1/userinfo`, { headers: { ...headers, authorization: `Bearer ${state.accessToken}` }, signal }));
    id = user.id ?? user.user_id ?? user.uid;
    name = user.nick_name ?? user.nickName ?? user.name ?? user.username ?? user.user_name ?? name;
  }
  const userId = nonEmptyStringField(id, 'Qoder user id');
  return { config: { region, userId, userName: typeof name === 'string' && name.trim() ? name : userId }, state };
};

export class QoderRefreshRejectedError extends Error {}

export const refreshQoderCredential = async (region: QoderRegion, refreshToken: string, fetcher: Fetcher): Promise<QoderCredential> => {
  const response = await fetcher(`${qoderOrigins[region].api}/api/v1/deviceToken/refresh`, {
    method: 'POST', headers: { ...qoderRegionHeaders(region), accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: refreshToken }), signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 400 || response.status === 401) {
    await response.body?.cancel();
    throw new QoderRefreshRejectedError(`Qoder rejected token refresh (HTTP ${response.status}). Reconnect the account.`);
  }
  const body = await readOAuthResponse(response);
  return readQoderCredential({
    accessToken: body.device_token ?? body.token ?? body.access_token,
    refreshToken: body.refresh_token ?? refreshToken,
    expiresAt: expiresAt(body),
  });
};
