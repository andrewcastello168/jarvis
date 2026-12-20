import { Injectable, Inject } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service';
import { AiFailure, type StructuredOutput } from '../ai/contracts';
import { privacyFor, type MessageRow } from '../assistant/types';
import { DB } from '../config';
import { ApiError } from '../http';
import { daysAfter, localTime } from '../proactive/time';
import { action, type Call } from './contracts';
import { nextMonth } from './lapse';
import { PluginService, type PluginActivity } from './service';

const lapseMention = /\blapse\b/i;
const hasReadIntent = (value: string) => /\b(what|which|list|show|find|summari[sz]e|check|how many|apa|tampilkan|ringkas)\b/i.test(value) &&
  /\b(expir\w*|renew\w*|jatuh tempo|kedaluwarsa)\b/i.test(value) &&
  /\b(subscriptions?|items?|documents?|langganan|dokumen)\b/i.test(value);
const create = /^create\s+(?:(?:a|an)\s+)?(?:lapse\s+)?expiration\s+item\s+"([^"]{1,100})"\s+on\s+(\d{4}-\d{2}-\d{2})\s+in\s+category\s+(\d{1,10})[.!]?$/i;
const noAction = /\b(don't|do not|don't want|never|jangan)\b/i;

export function localPluginTurn(value: string) {
  return lapseMention.test(value) || hasReadIntent(value) || /^create\s+(?:(?:a|an)\s+)?expiration\s+item\b/i.test(value);
}

export function parseTool(value: string, today: string, live = false): Call | null {
  if (noAction.test(value)) return null;
  const requested = create.exec(value);
  if (requested) return action('lapse.items.create', { itemName: requested[1], expiryDate: requested[2], mcId: Number(requested[3]), expiryType: 'ONCE' });
  if (/\b(create|add|update|edit|delete|remove|confirm|renew (?:it|this|the))\b/i.test(value)) return null;
  const specificItem = /^show (?:lapse )?item ([a-f\d-]{36})[.!]?$/i.exec(value);
  if (specificItem) return action('lapse.items.get', { itemId: specificItem[1] });
  if (/^(?:list|show) (?:my )?(?:lapse )?(?:expiration )?items[.!]?$/i.test(value)) return action('lapse.items.list', {});
  if (!hasReadIntent(value) && !(lapseMention.test(value) && /\b(upcoming|expir\w*|renewals)\b/i.test(value))) return null;
  const explicit = /\b(?:from|between) (\d{4}-\d{2}-\d{2}) (?:to|and|through) (\d{4}-\d{2}-\d{2})\b/i.exec(value);
  const exact = /\bon (\d{4}-\d{2}-\d{2})\b/i.exec(value);
  const days = /\bnext (\d{1,3}) days?\b/i.exec(value);
  const month = /\b(next month|bulan depan)\b/i.test(value);
  const thisMonth = /\b(this month|bulan ini)\b/i.test(value);
  const week = /\bnext week\b/i.test(value);
  const todayOnly = /\b(today|hari ini)\b/i.test(value);
  if (!explicit && !exact && !days && !month && !thisMonth && !week && !todayOnly && /\b(from|between|next|last|yesterday|tomorrow|on|before|after|since|until)\b/i.test(value)) {
    throw new ApiError(400, 'PLUGIN_ARGUMENTS', 'Use an explicit date range such as “from 2027-01-01 to 2027-01-15”.');
  }
  if (days && (Number(days[1]) < 1 || Number(days[1]) > 93)) throw new ApiError(400, 'PLUGIN_ARGUMENTS', 'Choose a range between 1 and 93 days.');
  const monday = daysAfter(today, (8 - new Date(today).getUTCDay()) % 7 || 7);
  const range = explicit ? { from: explicit[1], to: explicit[2] } : exact ? { from: exact[1], to: exact[1] } :
    month ? nextMonth(today) : thisMonth ? { from: today.slice(0, 7) + '-01', to: daysAfter(nextMonth(today).from, -1) } :
      week ? { from: monday, to: daysAfter(monday, 6) } : { from: today, to: daysAfter(today, todayOnly ? 0 : days ? Number(days[1]) - 1 : 13) };
  // Numeric category IDs belong to the local test catalog only. Never
  // guess an account's category or widen a category-specific request.
  if (live && /\b(subscriptions?|langganan|documents?|dokumen)\b/i.test(value)) return null;
  const categoryId = /\b(subscriptions?|langganan)\b/i.test(value) ? 1 : /\b(documents?|dokumen)\b/i.test(value) ? 2 : undefined;
  const summary = /\b(summari[sz]e|summary|how many|ringkas)\b/i.test(value);
  return action(summary ? 'lapse.items.summary' : 'lapse.items.upcoming', { ...range, categoryId });
}

@Injectable()
export class PluginRouting {
  constructor(@Inject(DB) private readonly db: Knex, private readonly engine: PluginService, private readonly brain: BrainService) {}

  get localAvailable() { return this.engine.enabled; }

  private async select(user: string, requestId: string, call: Call, signal: AbortSignal): Promise<Call> {
    if (call.tool !== 'lapse.items.upcoming' || !(await privacyFor(this.db, user)).pluginRoutingAi ||
        !this.brain.canRun('plugin_routing') || !await this.engine.canRead(user)) return call;
    const options = ['lapse.items.upcoming', 'lapse.items.summary'] as const;
    const response = z.strictObject({ tool: z.enum(options) });
    const structured: StructuredOutput = {
      name: 'jarvis_plugin_route',
      schema: { type: 'object', additionalProperties: false, required: ['tool'],
        properties: { tool: { type: 'string', enum: options } } },
      validate: value => response.safeParse(value).success,
    };
    try {
      const result = await this.brain.complete({
        userId: user, requestId, purpose: 'plugin_routing', structured,
        messages: [
          { role: 'system', content: 'Choose either an upcoming expiration list or a compact summary for a validated date-range read. Return only the allowlisted tool name.' },
          { role: 'user', content: JSON.stringify({ shape: 'date_range', preferredPresentation: 'list', allowedTools: options }) },
        ],
        authorize: async () => !!(await privacyFor(this.db, user)).pluginRoutingAi && await this.engine.canRead(user),
      }, AbortSignal.any([signal, AbortSignal.timeout(3500)]));
      return action(response.parse(result.structured).tool, call.args);
    } catch { return call; }
  }

  async execute(user: string, prompt: MessageRow, reply: MessageRow, signal: AbortSignal): Promise<{ text: string; activity?: PluginActivity }> {
    if (signal.aborted) throw new AiFailure('AI_CANCELLED');
    try {
      const zone = (await this.db('jarvis_profiles').where({ user_id: user }).first('timezone'))?.timezone ?? 'UTC';
      const call = parseTool(prompt.body!, localTime(new Date(), zone).day, this.engine.live);
      if (!call) return { text: 'Ask for upcoming expirations or specify a date range.' };
      if (this.engine.live && !['lapse.items.list','lapse.items.get','lapse.items.upcoming','lapse.items.summary'].includes(call.tool))
        return {text:'Open Lapse to edit an expiration or reminder.'};
      if (reply.channel === 'voice' && !['lapse.items.list', 'lapse.items.get', 'lapse.items.upcoming', 'lapse.items.summary'].includes(call.tool)) {
        return { text: 'Voice Mode can read mock Lapse items. Use Plugins to review a simulated change.' };
      }
      const planned = await this.select(user, reply.request_id!, call, signal);
      const activity = await this.engine.run(user, reply.request_id!, planned, {
        origin: 'assistant', conversationId: reply.conversation_id, replyId: reply.id,
      }, signal);
      if (signal.aborted) throw new AiFailure('AI_CANCELLED');
      const text = {
        pending: 'Review the proposed mock change before confirming.',
        succeeded: activity.mutation ? 'The mock action was verified.' : this.engine.live ? 'Here are your Lapse results.' : 'Here are the results from mock Lapse.',
        denied: 'Grant the required permission in Plugins first.',
        failed: activity.code === 'PLUGIN_CONNECTION' ? 'Please reconnect Lapse in Integrations.' : 'Lapse could not complete this request.',
        running: 'The tool request is already being processed.',
        cancelled: 'The tool request was cancelled.',
        expired: 'The confirmation expired.',
        ambiguous: 'The outcome could not be verified. Check the item before trying again.',
      }[activity.state];
      return { text, activity };
    } catch (error) {
      if (signal.aborted || error instanceof AiFailure) throw new AiFailure('AI_CANCELLED');
      return { text: error instanceof ApiError ? (error.getResponse() as { message: string }).message : 'The Lapse tool is unavailable.' };
    }
  }
}
