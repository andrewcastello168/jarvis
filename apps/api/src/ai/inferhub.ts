import { z } from 'zod';
import type { Model } from './config.js';

// Keep the provider's free-form messages, echoed inputs and raw field paths out of telemetry.
const fields = {
  model: 'Check the exact model ID and access in the provider catalog. An alias may have no active provider.',
  messages: 'Check the prompt and whether the selected model accepts text chat.',
  max_tokens: 'Check Output limit and the max_tokens parameter in shared model settings.',
  max_completion_tokens: 'Check Output limit and the max_completion_tokens parameter in shared model settings.',
  temperature: 'Check Temperature in the provider or route settings.',
  response_format: 'Check structured output support for this model.',
  stream: 'Check whether the model supports the requested streaming mode.',
  stream_options: 'Check Request stream usage in shared model settings.',
  'x-max-input-price': 'Check the input bid format and provider requirements.',
  'x-max-output-price': 'Check the output bid format and provider requirements.',
};

const issue = z.object({
  loc: z.array(z.union([z.string(), z.number()])).optional(),
  param: z.string().nullish(),
  field: z.string().nullish(),
  type: z.string().optional(),
  code: z.string().optional(),
});

export function validationHint(body: unknown) {
  const envelope = z.object({ error: z.unknown(), detail: z.unknown() }).partial().safeParse(body);
  const { error, detail } = envelope.success ? envelope.data : {};
  const nested = z.object({ detail: z.unknown() }).safeParse(error);
  const issues = [detail, nested.success ? nested.data.detail : null];
  const candidates = [error, ...issues.flatMap((value) => (Array.isArray(value) ? value : [value])), body];
  for (const candidate of candidates) {
    const parsed = issue.safeParse(candidate);
    if (!parsed.success) continue;
    const { loc, param, field, type, code } = parsed.data;
    const name = [param, field, ...(loc ?? [])].find(
      (v): v is keyof typeof fields => typeof v === 'string' && Object.hasOwn(fields, v),
    );
    if (!name) continue;
    const reason =
      type === 'missing'
        ? 'required'
        : type === 'extra_forbidden' || code === 'unsupported_parameter'
          ? 'unsupported'
          : 'rejected';
    return `HTTP 422 · ${name} ${reason}. ${fields[name]}`;
  }
  const reason = z.object({ code: z.string().nullish(), error_class: z.string().nullish() }).safeParse(error);
  if (reason.success) {
    const code = reason.data.code || reason.data.error_class;
    if (code && ['invalid_model', 'model_not_found', 'unsupported_model', 'model_unavailable'].includes(code))
      return 'HTTP 422 · Model rejected. ' + fields.model;
    if (code === 'context_length_exceeded') return 'HTTP 422 · Shorten the prompt or lower the output limit.';
  }
  return 'HTTP 422 · The provider rejected this request without a recognized field. Check the model and provider request log.';
}

// Catalog metadata is advisory. Never infer a model's availability from its ID or a price.
const count = z.number().int().positive().max(100_000_000).optional().catch(undefined);
const metadata = z.object({
  owned_by: z.literal('alias').optional().catch(undefined),
  output_modality: z.enum(['text', 'image', 'video', 'audio']).optional().catch(undefined),
  supports_temperature: z.boolean().optional().catch(undefined),
  input_token_limit: count,
  max_output_tokens: count,
  supported_parameters: z.array(z.string()).min(1).max(100).optional().catch(undefined),
});
export type CatalogHints = {
  alias?: true;
  output?: 'text' | 'image' | 'video' | 'audio';
  omitTemperature?: true;
  inputLimit?: number;
  outputLimit?: number;
  outputParameter?: Model['outputParameter'];
};

export function catalogHints(entry: unknown): CatalogHints | undefined {
  const data = metadata.parse(entry);
  const hints: CatalogHints = {};
  if (data.owned_by === 'alias') hints.alias = true;
  if (data.output_modality) hints.output = data.output_modality;
  if (data.supports_temperature === false) hints.omitTemperature = true;
  if (data.input_token_limit) hints.inputLimit = data.input_token_limit;
  if (data.max_output_tokens) hints.outputLimit = data.max_output_tokens;
  const params = data.supported_parameters ?? [];
  const supported = (['max_tokens', 'max_completion_tokens'] as const).filter((p) => params.includes(p));
  if (supported.length === 1) hints.outputParameter = supported[0];
  return Object.keys(hints).length ? hints : undefined;
}
