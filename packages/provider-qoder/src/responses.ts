import type { CanonicalOpenAIResponsesPayload } from '@floway-dev/protocols/openai-responses';
import { isRecord, type ProviderModel } from '@floway-dev/provider';

const withoutBreakpoint = (part: unknown): unknown => {
  if (!isRecord(part) || !('prompt_cache_breakpoint' in part)) return part;
  const { prompt_cache_breakpoint: _, ...rest } = part;
  return rest;
};

// https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/client/impl/inference/request.ts
export const qoderResponsesBody = (model: ProviderModel, payload: Omit<CanonicalOpenAIResponsesPayload, 'model'>): Record<string, unknown> => {
  const {
    prompt_cache_key: _key, prompt_cache_options: _cache, previous_response_id: _previous, temperature: _temperature,
    top_p: _topP, reasoning, text, include, truncation, ...rest
  } = payload;
  const contextLength = isRecord(model.providerData) ? model.providerData.contextLength : undefined;
  const body: Record<string, unknown> = {
    ...rest, model: model.upstreamModelId, stream: true, store: false,
    metadata: {
      ...(typeof contextLength === 'number' && { context_length: String(contextLength) }),
      ...payload.metadata, session_type: 'qcode',
    },
    input: payload.input.map(item => ({
      ...item,
      ...('content' in item && Array.isArray(item.content) && { content: item.content.map(withoutBreakpoint) }),
      ...('output' in item && Array.isArray(item.output) && { output: item.output.map(withoutBreakpoint) }),
    })),
  };
  if (text) {
    const { verbosity: _, ...format } = text;
    if (Object.keys(format).length) body.text = format;
  }
  if (reasoning) {
    const { summary: _, ...options } = reasoning;
    body.reasoning = options;
  }
  if (include?.includes('reasoning.encrypted_content')) body.include = ['reasoning.encrypted_content'];
  if (truncation && truncation !== 'auto') body.truncation = truncation;
  if (payload.tools?.length) body.parallel_tool_calls = false;
  return body;
};
