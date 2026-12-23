import { z } from 'zod';

export const topicPurposes = ['topic_resolution', 'topic_expansion', 'topic_source_relevance'] as const;
const interestPurposes = ['interest_recommendation', 'interest_validation'] as const;
export const purposes = [...topicPurposes, ...interestPurposes, 'plugin_routing', 'assistant_chat', 'memory_extraction', 'article_classification', 'article_summary', 'radar_scoring', 'daily_briefing', 'complex_reasoning'] as const;
export type Purpose = typeof purposes[number] | 'provider_probe';

const modelId = z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*(\/[a-zA-Z0-9][a-zA-Z0-9._-]*)*$/);
const money = z.number().int().min(0).max(1_000_000_000);
const modelFields = z.strictObject({
  id: z.string().max(160).regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/),
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  streaming: z.boolean(),
  structuredOutput: z.boolean().default(false),
  streamUsageOption: z.boolean().default(false),
  outputParameter: z.enum(['max_tokens', 'max_completion_tokens']).default('max_tokens'),
  maxInputTokens: z.number().int().min(256).max(32768),
  maxOutputTokens: z.number().int().min(64).max(8192),
  timeoutMs: z.number().int().min(250).max(120_000),
  providerPricing: z.boolean().optional(),
  adaptiveBidding: z.boolean().optional(),
  inputMicrosPerMillion: money,
  outputMicrosPerMillion: money,
  cachedMicrosPerMillion: money.optional(),
}).refine(model => model.cachedMicrosPerMillion === undefined || model.cachedMicrosPerMillion <= model.inputMicrosPerMillion);

// The existing price columns are non-null. A zero pair is only a storage
// sentinel in Standard mode. It must never be used for billing or bidding.
export const modelSchema = z.preprocess(
  (raw) => {
    if (
      raw &&
      typeof raw === 'object' &&
      'providerPricing' in raw &&
      raw.providerPricing === true &&
      !('inputMicrosPerMillion' in raw) &&
      !('outputMicrosPerMillion' in raw)
    ) {
      return { ...raw, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0 };
    }
    return raw;
  },
  modelFields.refine(
    (model) =>
      !model.providerPricing ||
      (!model.adaptiveBidding &&
        model.inputMicrosPerMillion === 0 &&
        model.outputMicrosPerMillion === 0 &&
        model.cachedMicrosPerMillion === undefined),
    'Standard pricing cannot be combined with bid or cached rates.',
  ),
);

export type Model = z.output<typeof modelSchema>;
const mockModel: Model = {
  id: 'mock/editorial', name: 'Editorial mock', enabled: true, streaming: true, structuredOutput: true,
  streamUsageOption: false, outputParameter: 'max_tokens', maxInputTokens: 8192, maxOutputTokens: 512,
  timeoutMs: 15000, inputMicrosPerMillion: 0, outputMicrosPerMillion: 0,
};

const envSchema = z.object({
  JARVIS_AI_MODE: z.enum(['disabled', 'mock', 'inferhub']).default('disabled'),
  JARVIS_INFERHUB_API_KEY: z.string().trim().max(4096).optional(),
  JARVIS_AI_MODELS_JSON: z.string().max(65536).optional(),
  JARVIS_AI_ROUTES_JSON: z.string().max(4096).optional(),
  JARVIS_AI_USER_DAILY_MICROS: z.coerce.number().int().min(0).max(1_000_000_000).default(1_000_000),
  JARVIS_AI_USER_MONTHLY_MICROS: z.coerce.number().int().min(0).max(1_000_000_000).default(10_000_000),
  JARVIS_AI_APP_DAILY_MICROS: z.coerce.number().int().min(0).max(1_000_000_000).default(10_000_000),
  JARVIS_AI_APP_MONTHLY_MICROS: z.coerce.number().int().min(0).max(1_000_000_000).default(100_000_000),
  JARVIS_INTEREST_AI_DAILY: z.coerce.number().int().min(0).max(100).default(5),
  JARVIS_AI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(8),
  JARVIS_AI_USER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(1),
  JARVIS_AI_APP_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(8),
});

function parseJson<T extends z.ZodType>(schema: T, raw: string, name: string): z.output<T> {
  try {
    const parsed = schema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch { /* Report the variable name without its value. */ }
  throw new Error(`Invalid ${name}`);
}

export function readAiConfig(env: NodeJS.ProcessEnv) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) throw new Error(`Invalid AI environment: ${parsed.error.issues.map(issue => issue.path.join('.')).join(', ')}`);
  const value = parsed.data;
  const mode = value.JARVIS_AI_MODE;
  const models = value.JARVIS_AI_MODELS_JSON?.trim()
    ? parseJson(z.array(modelSchema.refine(model => modelId.safeParse(model.id).success)).max(50), value.JARVIS_AI_MODELS_JSON, 'JARVIS_AI_MODELS_JSON')
    : mode === 'mock' ? [mockModel] : [];
  const routes: Partial<Record<Purpose, string>> = value.JARVIS_AI_ROUTES_JSON?.trim()
    ? parseJson(z.partialRecord(z.enum(purposes), modelId), value.JARVIS_AI_ROUTES_JSON, 'JARVIS_AI_ROUTES_JSON')
    : mode === 'mock' && !value.JARVIS_AI_MODELS_JSON?.trim() ? { assistant_chat: mockModel.id, memory_extraction: mockModel.id, radar_scoring: mockModel.id, daily_briefing: mockModel.id, plugin_routing: mockModel.id, topic_resolution: mockModel.id, topic_expansion: mockModel.id, topic_source_relevance: mockModel.id, interest_recommendation: mockModel.id, interest_validation: mockModel.id } : {};
  const byId = new Map(models.map(model => [model.id, model]));
  if (byId.size !== models.length) throw new Error('Duplicate model in JARVIS_AI_MODELS_JSON');
  for (const [purpose, id] of Object.entries(routes)) {
    const model = byId.get(id);
    if (!model?.enabled || (purpose === 'assistant_chat' && !model.streaming) || (['article_summary','article_classification','memory_extraction', 'radar_scoring', 'daily_briefing', 'plugin_routing', ...topicPurposes, ...interestPurposes].includes(purpose) && !model.structuredOutput)) {
      throw new Error(`JARVIS_AI_ROUTES_JSON has no compatible enabled model for ${purpose}`);
    }
  }
  if (mode === 'mock' && models.some(model => model.providerPricing || !model.id.startsWith('mock/'))) {
    throw new Error('Mock models require a mock/ prefix');
  }
  if (mode === 'inferhub' && models.some(model => model.id.startsWith('mock/') ||
    (!model.providerPricing && (model.inputMicrosPerMillion === 0 || model.outputMicrosPerMillion === 0)))) {
    throw new Error('InferHub routes require Standard pricing or explicit positive input and output bid ceilings');
  }
  return {
    mode, models, routes, key: value.JARVIS_INFERHUB_API_KEY || undefined,
    userDaily: value.JARVIS_AI_USER_DAILY_MICROS, userMonthly: value.JARVIS_AI_USER_MONTHLY_MICROS,
    appDaily: value.JARVIS_AI_APP_DAILY_MICROS, appMonthly: value.JARVIS_AI_APP_MONTHLY_MICROS,
    recommendationDaily: value.JARVIS_INTEREST_AI_DAILY,
    requestsPerMinute: value.JARVIS_AI_REQUESTS_PER_MINUTE,
    userConcurrency: value.JARVIS_AI_USER_CONCURRENCY, appConcurrency: value.JARVIS_AI_APP_CONCURRENCY,
  };
}

export type AiConfig = ReturnType<typeof readAiConfig>;
