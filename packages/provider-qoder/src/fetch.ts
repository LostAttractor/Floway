import { readQoderCredential, readQoderRecord, type QoderConfig, type QoderCredential } from './account.ts';
import { QoderRefreshRejectedError, refreshQoderCredential } from './oauth.ts';
import { qoderOrigins, qoderRegionHeaders } from './regions.ts';
import { dispatchUpstreamFetch, getProviderRepo, isRecord, type Fetcher, type FetchInit, type UpstreamFetchOptions } from '@floway-dev/provider';

const fresh = (credential: QoderCredential) => credential.expiresAt > Date.now() + 60_000;

const refreshLease = (state: unknown) => {
  if (!isRecord(state) || !isRecord(state.refreshLease)) return null;
  const { owner, until } = state.refreshLease;
  if (typeof owner !== 'string' || typeof until !== 'number' || !Number.isFinite(until)) throw new TypeError('Invalid Qoder refresh lease');
  return { owner, until };
};

const ensureToken = async (id: string, config: QoderConfig, rejectedToken: string | undefined, fetcher: Fetcher, signal?: AbortSignal | null): Promise<string> => {
  const repo = getProviderRepo().upstreams;
  const owner = crypto.randomUUID();
  for (;;) {
    signal?.throwIfAborted();
    const row = await repo.getById(id);
    if (!row) throw new Error(`Qoder upstream ${id} no longer exists`);
    const account = readQoderRecord(row);
    if (account.config.region !== config.region || account.config.userId !== config.userId) throw new Error('Qoder account changed during request');
    const previous = account.state;
    if (previous.accessToken !== rejectedToken && fresh(previous)) return previous.accessToken;
    const lease = refreshLease(row.state);
    if (lease?.owner === owner) {
      let rotated: QoderCredential;
      try {
        rotated = await refreshQoderCredential(config.region, previous.refreshToken, fetcher);
      } catch (error) {
        await repo.saveState(id, current => refreshLease(current)?.owner === owner ? readQoderCredential(current) : current);
        throw error;
      }
      // A new login can replace this grant while the HTTP exchange is in flight.
      await repo.saveState(id, current => refreshLease(current)?.owner === owner ? rotated : current);
      const updated = await repo.getById(id);
      if (updated && readQoderRecord(updated).state.accessToken === rotated.accessToken) return rotated.accessToken;
      continue;
    }
    const now = Date.now();
    if (lease && lease.until > now) {
      await new Promise(resolve => setTimeout(resolve, Math.min(500, lease.until - now)));
      continue;
    }
    // Take the lease before consuming the rotating token, across both Node processes and Workers.
    // The grace period exceeds the 30-second exchange timeout and permits recovery after a crash.
    await repo.saveState(id, (current, version) => {
      if (version !== row.configVersion || (refreshLease(current)?.until ?? 0) > now) return current;
      const latest = readQoderCredential(current);
      if (latest.accessToken !== previous.accessToken || latest.refreshToken !== previous.refreshToken) return current;
      return { ...latest, refreshLease: { owner, until: now + 60_000 } };
    });
  }
};

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/client/pipeline/valve/attributionValve.ts
// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/client/pipeline/valve/authValve.ts
// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/package.json
export const qoderFetch = async (id: string, config: QoderConfig, credential: QoderCredential, path: string, init: FetchInit, options: UpstreamFetchOptions): Promise<Response> => {
  const send = (token: string) => {
    const headers = new Headers(init.headers);
    for (const [name, value] of Object.entries(qoderRegionHeaders(config.region))) headers.set(name, value);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set('Cosy-ClientType', '13');
    headers.set('Cosy-Version', '0.29.2');
    headers.set('X-Request-Id', crypto.randomUUID());
    return dispatchUpstreamFetch(options, `${qoderOrigins[config.region].api}/qsvr${path}`, { ...init, headers });
  };
  const token = fresh(credential) ? credential.accessToken : await ensureToken(id, config, undefined, options.fetcher, init.signal);
  const response = await send(token);
  if (response.status !== 401) return response;
  const newToken = await ensureToken(id, config, token, options.fetcher, init.signal).catch(async error => {
    // Keep the original inference/catalog denial available when reauthorization is required.
    if (error instanceof QoderRefreshRejectedError) return null;
    await response.body?.cancel().catch(() => {});
    throw error;
  });
  if (newToken === null) return response;
  await response.body?.cancel();
  return await send(newToken);
};
