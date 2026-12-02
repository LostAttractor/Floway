import { isRecord, type ProviderModel, type FlagId } from '@floway-dev/provider';

const positive = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/model-catalog.ts
export const qoderModels = (value: unknown, enabledFlags: ReadonlySet<FlagId>): ProviderModel[] | null => {
  if (!isRecord(value) || !Array.isArray(value.qcode)) return null;
  return value.qcode.flatMap((entry: unknown): ProviderModel[] => {
    if (!isRecord(entry) || typeof entry.key !== 'string' || !entry.key.trim() || entry.enable === false) return [];
    const id = entry.key.trim();
    const thinking = isRecord(entry.thinking_config) ? entry.thinking_config : {};
    const effortConfig = isRecord(thinking.enabled) && isRecord(thinking.enabled.efforts) ? thinking.enabled.efforts : {};
    const supported = Object.keys(effortConfig).filter(level => level.trim());
    const defaultEffort = supported.find(level => isRecord(effortConfig[level]) && effortConfig[level].is_default === true)
      ?? (supported.includes('medium') ? 'medium' : supported[0]);
    if (isRecord(thinking.disabled) && !supported.includes('none')) supported.unshift('none');
    const tiers = isRecord(entry.context_config)
      ? Object.values(entry.context_config).filter(isRecord).map(tier => positive(tier.token_count)).filter(tokens => tokens !== undefined)
      : [];
    const maxTier = tiers.length ? Math.max(...tiers) : undefined;
    const context = maxTier ?? positive(entry.default_context_window) ?? positive(entry.max_input_tokens);
    const output = positive(entry.max_output_tokens);
    return [{
      id, upstreamModelId: id, display_name: typeof entry.display_name === 'string' && entry.display_name.trim() ? entry.display_name : id,
      owned_by: 'qoder', kind: 'chat', endpoints: { openaiResponses: {} }, enabledFlags,
      limits: { ...(context !== undefined && { max_context_window_tokens: context }), ...(output !== undefined && { max_output_tokens: output }) },
      ...(maxTier !== undefined && { providerData: { contextLength: maxTier } }),
      chat: {
        modalities: { input: entry.is_vl === true ? ['text', 'image'] : ['text'], output: ['text'] },
        ...(entry.is_reasoning === true && {
          reasoning: {
            ...(isRecord(thinking.disabled) && { mandatory: false }),
            ...(defaultEffort && { effort: { supported, default: defaultEffort } }),
          },
        }),
      },
      opaqueBlobCompatibilityScope: { bindToUpstream: true },
    }];
  });
};
