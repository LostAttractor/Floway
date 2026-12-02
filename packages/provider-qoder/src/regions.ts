export type QoderRegion = 'global' | 'cn';

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/regions.ts
export const qoderOrigins = {
  global: { api: 'https://api.qoder.sh', website: 'https://qoder.com' },
  cn: { api: 'https://gateway.qoder.com.cn', website: 'https://qoder.cn' },
} as const;

export const qoderRegionHeaders = (region: QoderRegion): Record<string, string> =>
  region === 'global' ? { 'X-Qoder-Region': '2' } : {};

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/oauth-client.ts
export const qoderAuthorizationUrl = (region: QoderRegion, challenge: string, nonce: string): string => {
  const params = new URLSearchParams({ sourceType: 'QwenCode', challenge, challenge_method: 'S256', nonce, client_id: 'ecaf4a7a-5e5b-4659-9a95-7a1570012a41' });
  return `${qoderOrigins[region].website}/device/selectAccounts?${params}`;
};
