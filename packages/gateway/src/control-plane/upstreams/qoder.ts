import { resolveControlPlaneFetcher } from './proxy-resolution.ts';
import { upstreamErrorMessage } from './shared.ts';
import { fullUpstreamActionError } from '../../access-control/upstream-edit.ts';
import { userFromContext } from '../../middleware/auth.ts';
import type { CtxWithJson } from '../../middleware/zod-validator.ts';
import { getRepo } from '../../repo/index.ts';
import { getRuntimeLocation } from '../../runtime/runtime-info.ts';
import type { qoderLoginPollBody } from '../schemas.ts';
import { saveUpstream } from '../shared/save-upstreams.ts';
import { pollQoderLogin } from '@floway-dev/provider-qoder';

export const qoderLoginPoll = async (c: CtxWithJson<typeof qoderLoginPollBody>) => {
  const { id, region, nonce, verifier, proxy_fallback_list } = c.req.valid('json');
  const denied = await fullUpstreamActionError(userFromContext(c), id);
  if (denied) return c.json({ error: denied.error }, denied.status);
  const previous = id ? await getRepo().upstreams.getById(id) : null;
  if (id && previous?.kind !== 'qoder') return c.json({ error: 'Qoder upstream not found' }, 404);
  let fetcher;
  try {
    fetcher = await resolveControlPlaneFetcher({ upstreamId: id || undefined, override: proxy_fallback_list, runtimeLocation: getRuntimeLocation(c.req.raw) });
  } catch (error) {
    return c.json({ error: upstreamErrorMessage(error) }, 400);
  }
  let patch;
  try {
    patch = await pollQoderLogin(region, nonce, verifier, fetcher, AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(30_000)]));
  } catch (error) {
    return c.json({ error: upstreamErrorMessage(error) }, 502);
  }
  if (!patch) return c.json({ status: 'pending' as const });
  if (previous) {
    await saveUpstream({ previous, next: { ...previous, ...patch, updatedAt: new Date().toISOString() } });
    return c.json({ status: 'complete' as const, patch: { config: patch.config, state: { expiresAt: patch.state.expiresAt } } });
  }
  return c.json({ status: 'complete' as const, patch });
};
