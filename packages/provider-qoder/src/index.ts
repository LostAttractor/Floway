import { readQoderRecord } from './account.ts';
import { QODER_DEFAULT_FLAGS } from './defaults.ts';
import { qoderFetch } from './fetch.ts';
import { qoderModels } from './models.ts';
import { qoderResponsesBody } from './responses.ts';
import { parseOpenAIResponsesStream } from '@floway-dev/protocols/openai-responses';
import { fetchUpstreamModels, identityWrapUpstreamCall, jsonRequestBody, resolveEffectiveFlags, streamingProviderCall, type ProviderModule } from '@floway-dev/provider';

export { readQoderConfig, readQoderCredential, readQoderRecord, type QoderCredential, type QoderConfig } from './account.ts';
export { pollQoderLogin } from './oauth.ts';

const unsupported = async (): Promise<never> => { throw new Error('This endpoint is unavailable on Qoder'); };

export const qoderProviderModule: ProviderModule = {
  defaultFlags: QODER_DEFAULT_FLAGS,
  create(record) {
    const { config, state } = readQoderRecord(record);
    const enabledFlags = resolveEffectiveFlags([QODER_DEFAULT_FLAGS, record.flagOverrides]);
    return {
      kind: 'qoder', upstreamId: record.id, name: record.name, modelsCache: record.modelsCache,
      disabledPublicModelIds: record.disabledPublicModelIds, modelPrefix: record.modelPrefix, serviceTierPolicy: record.serviceTierPolicy,
      inboundHeaderAllowlist: ['x-session-id', 'x-request-set-id'],
      instance: {
        runScheduledTask: async () => {},
        // https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/client/impl/models/models.ts
        getProvidedModels: fetcher => fetchUpstreamModels(
          () => qoderFetch(record.id, config, state, '/api/v3/model/list?categories=qcode', { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }, { fetcher, wrapUpstreamCall: identityWrapUpstreamCall }),
          json => qoderModels(json, enabledFlags),
        ),
        // https://github.com/QwenLM/qwen-code/blob/008bc0cef46a62b68625e431b7824a225009f989/packages/harness/core/src/qoder/api/client/impl/inference/inference.ts
        async callOpenAIResponses(model, payload, action, signal, options) {
          if (action === 'compact') throw new Error('Qoder has no native Responses compaction endpoint');
          const headers = new Headers({ accept: 'text/event-stream', 'content-type': 'application/json' });
          for (const name of ['x-session-id', 'x-request-set-id']) headers.set(name, options.headers.get(name) ?? crypto.randomUUID());
          const modelKey = model.upstreamModelId;
          const response = qoderFetch(record.id, config, state, '/api/v1/responses?AgentId=agent_common', {
            method: 'POST', headers, body: jsonRequestBody(qoderResponsesBody(modelKey, payload)), signal,
          }, options);
          return { action, ...await streamingProviderCall(response, parseOpenAIResponsesStream, modelKey, signal) };
        },
        callAlphaSearch: unsupported,
        callOpenAIChatCompletions: unsupported,
        callAnthropicMessages: unsupported,
        callAnthropicMessagesCountTokens: unsupported,
        callGeminiGenerateContent: unsupported,
        callGeminiGenerateContentCountTokens: unsupported,
        callOpenAICompletions: unsupported,
        callOpenAIEmbeddings: unsupported,
        callOpenAIImagesGenerations: unsupported,
        callOpenAIImagesEdits: unsupported,
        callOpenAIAudioTranscriptions: unsupported,
        callRerank: unsupported,
        callDecision: unsupported,
      },
    };
  },
};
