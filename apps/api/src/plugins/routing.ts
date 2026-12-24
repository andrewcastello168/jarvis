import { Injectable, Inject } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { BrainService } from '../ai/service.js';
import { AiFailure, type StructuredOutput } from '../ai/contracts.js';
import { privacyFor, type MessageRow } from '../assistant/types.js';
import { DB } from '../config.js';
import { ApiError } from '../http.js';
import { daysAfter, localTime } from '../proactive/time.js';
import { action, type Call } from './contracts.js';
import { nextMonth } from './lapse.js';
import { PluginService, type PluginActivity } from './service.js';

const reminder =
  /^(?:please\s+|tolong\s+)?(?:remind me|ingatkan(?: saya| aku| gw| gue)?|(?:create|add|buat|tambah)(?: a)?(?: lapse)? (?:reminder|event|pengingat|acara))\b/i;
const agenda = /\b(?:reminders?|events?|agenda|schedule|meetings?|jadwal|pengingat|acara)\b/i;
const lapseMention = /\blapse\b/i;
const hasReadIntent = (value: string) =>
  /\b(what|which|list|show|find|summari[sz]e|check|how many|apa|tampilkan|ringkas)\b/i.test(value) &&
  /\b(expir\w*|renew\w*|jatuh tempo|kedaluwarsa)\b/i.test(value) &&
  /\b(subscriptions?|items?|documents?|langganan|dokumen)\b/i.test(value);
const create =
  /^create\s+(?:(?:a|an)\s+)?(?:lapse\s+)?expiration\s+item\s+"([^"]{1,100})"\s+on\s+(\d{4}-\d{2}-\d{2})\s+in\s+category\s+(\d{1,10})[.!]?$/i;
const noAction = /\b(don't|do not|don't want|never|jangan)\b/i;

export function localPluginTurn(value: string) {
  const personalAgenda =
    /\b(?:(?:my|upcoming) (?:reminders?|events?|schedule|meetings?|agenda)|(?:jadwal|pengingat|acara) (?:saya|aku|gw|gue|besok|hari ini))\b/i;
  return (
    reminder.test(value) ||
    personalAgenda.test(value) ||
    lapseMention.test(value) ||
    hasReadIntent(value) ||
    /^create\s+(?:(?:a|an)\s+)?expiration\s+item\b/i.test(value)
  );
}

export function parseTool(value: string, today: string, live = false): Call | null {
  if (noAction.test(value)) return null;
  if (live && reminder.test(value)) return action('lapse.categories', { kind: 'EVENT' });
  const requested = create.exec(value);
  if (
    live &&
    lapseMention.test(value) &&
    /\b(update|edit|delete|remove|reschedule|ubah|hapus|pindahkan)\b/i.test(value)
  ) {
    // Opening a current, scoped record is required before any edit.
    return action('lapse.items.list', { includeEvents: true });
  }
  if (requested)
    return action('lapse.items.create', {
      itemName: requested[1],
      expiryDate: requested[2],
      mcId: Number(requested[3]),
      expiryType: 'ONCE',
    });
  if (/\b(create|add|update|edit|delete|remove|confirm|renew (?:it|this(?! month\b| week\b)|the))\b/i.test(value))
    return null;
  const specificItem = /^show (?:lapse )?item ([a-f\d-]{36})[.!]?$/i.exec(value);
  if (specificItem) return action('lapse.items.get', { itemId: specificItem[1] });
  if (/^(?:list|show) (?:my )?(?:lapse )?(?:expiration )?items[.!]?$/i.test(value))
    return action('lapse.items.list', live && !/expiration/i.test(value) ? { includeEvents: true } : {});
  if (
    !(live && agenda.test(value)) &&
    !hasReadIntent(value) &&
    !(lapseMention.test(value) && /\b(upcoming|expir\w*|renewals)\b/i.test(value))
  )
    return null;
  const explicit = /\b(?:from|between) (\d{4}-\d{2}-\d{2}) (?:to|and|through) (\d{4}-\d{2}-\d{2})\b/i.exec(value);
  const exact = /\bon (\d{4}-\d{2}-\d{2})\b/i.exec(value);
  const tomorrow = /\b(tomorrow|besok)\b/i.test(value);
  const days = /\bnext (\d{1,3}) days?\b/i.exec(value);
  const month = /\b(next month|bulan depan)\b/i.test(value);
  const thisMonth = /\b(this month|bulan ini)\b/i.test(value);
  const week = /\bnext week\b/i.test(value);
  const todayOnly = /\b(today|hari ini)\b/i.test(value);
  if (
    !tomorrow &&
    !explicit &&
    !exact &&
    !days &&
    !month &&
    !thisMonth &&
    !week &&
    !todayOnly &&
    /\b(from|between|next|last|yesterday|tomorrow|on|before|after|since|until)\b/i.test(value)
  ) {
    throw new ApiError(
      400,
      'PLUGIN_ARGUMENTS',
      'Use an explicit date range such as “from 2027-01-01 to 2027-01-15”.',
    );
  }
  if (days && (Number(days[1]) < 1 || Number(days[1]) > 93))
    throw new ApiError(400, 'PLUGIN_ARGUMENTS', 'Choose a range between 1 and 93 days.');
  const monday = daysAfter(today, (8 - new Date(today).getUTCDay()) % 7 || 7);
  const range = explicit
    ? { from: explicit[1], to: explicit[2] }
    : exact
      ? { from: exact[1], to: exact[1] }
      : tomorrow
        ? { from: daysAfter(today, 1), to: daysAfter(today, 1) }
        : month
          ? nextMonth(today)
          : thisMonth
            ? { from: today.slice(0, 7) + '-01', to: daysAfter(nextMonth(today).from, -1) }
            : week
              ? { from: monday, to: daysAfter(monday, 6) }
              : { from: today, to: daysAfter(today, todayOnly ? 0 : days ? Number(days[1]) - 1 : 13) };
  // Resolve names against the delegated catalog, never a presumed account ID.
  const category = /\b(subscriptions?|langganan)\b/i.test(value)
    ? 'subscriptions'
    : /\b(documents?|dokumen)\b/i.test(value)
      ? 'documents'
      : undefined;
  const filter = live ? { category } : { categoryId: category === 'subscriptions' ? 1 : category ? 2 : undefined };
  const summary = /\b(summari[sz]e|summary|how many|ringkas)\b/i.test(value);
  return action(summary ? 'lapse.items.summary' : 'lapse.items.upcoming', {
    ...range,
    ...filter,
    ...(live && agenda.test(value) && !category && { includeEvents: true }),
  });
}

@Injectable()
export class PluginRouting {
  constructor(
    @Inject(DB) private readonly db: Knex,
    private readonly engine: PluginService,
    private readonly brain: BrainService,
  ) {}

  get localAvailable() {
    return this.engine.enabled;
  }

  private async select(user: string, requestId: string, call: Call, signal: AbortSignal): Promise<Call> {
    if (
      call.tool !== 'lapse.items.upcoming' ||
      !(await privacyFor(this.db, user)).pluginRoutingAi ||
      !this.brain.canRun('plugin_routing') ||
      !(await this.engine.canRead(user))
    )
      return call;
    const options = ['lapse.items.upcoming', 'lapse.items.summary'] as const;
    const response = z.strictObject({ tool: z.enum(options) });
    const structured: StructuredOutput = {
      name: 'jarvis_plugin_route',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['tool'],
        properties: { tool: { type: 'string', enum: options } },
      },
      validate: (value) => response.safeParse(value).success,
    };
    try {
      const result = await this.brain.complete(
        {
          userId: user,
          requestId,
          purpose: 'plugin_routing',
          structured,
          messages: [
            {
              role: 'system',
              content:
                'Choose either an upcoming expiration list or a compact summary for a validated date-range read. Return only the allowlisted tool name.',
            },
            {
              role: 'user',
              content: JSON.stringify({
                shape: 'date_range',
                preferredPresentation: 'list',
                allowedTools: options,
              }),
            },
          ],
          authorize: async () =>
            !!(await privacyFor(this.db, user)).pluginRoutingAi && (await this.engine.canRead(user)),
        },
        AbortSignal.any([signal, AbortSignal.timeout(3500)]),
      );
      return action(response.parse(result.structured).tool, call.args);
    } catch {
      return call;
    }
  }

  async execute(
    user: string,
    prompt: MessageRow,
    reply: MessageRow,
    signal: AbortSignal,
  ): Promise<{ text: string; activity?: PluginActivity }> {
    if (signal.aborted) throw new AiFailure('AI_CANCELLED');
    try {
      const zone =
        (await this.db('jarvis_profiles').where({ user_id: user }).first('timezone'))?.timezone ?? 'UTC';
      if (!this.engine.enabled && localPluginTurn(prompt.body!))
        return { text: 'Lapse isn’t available yet. No action was taken.' };
      const call = parseTool(prompt.body!, localTime(new Date(), zone).day, this.engine.live);
      if (!call)
        return {
          text: this.engine.live
            ? 'No action taken. Ask for upcoming Lapse events or expirations, then select the record you want to change.'
            : 'Ask for upcoming expirations or specify a date range.',
        };
      if (
        reply.channel === 'voice' &&
        !['lapse.items.list', 'lapse.items.get', 'lapse.items.upcoming', 'lapse.items.summary'].includes(call.tool)
      )
        return { text: 'Use text chat to review a Lapse change. Nothing was changed.' };
      if (this.engine.live && call.tool === 'lapse.categories') {
        const detail = await this.engine.detail(user, 'lapse');
        if (!detail.permissions.some((p) => p.scope === 'items:create' && p.granted))
          return { text: 'Connect Lapse with permission to create reminders first. Nothing was created.' };
      }
      const planned = await this.select(user, reply.request_id!, call, signal);
      const activity = await this.engine.run(
        user,
        reply.request_id!,
        planned,
        {
          origin: 'assistant',
          conversationId: reply.conversation_id,
          replyId: reply.id,
        },
        signal,
      );
      if (signal.aborted) throw new AiFailure('AI_CANCELLED');
      const text = {
        pending: this.engine.live
          ? 'Review this change before confirming.'
          : 'Review the proposed mock change before confirming.',
        succeeded: activity.mutation
          ? this.engine.live
            ? 'Change verified in Lapse.'
            : 'The mock action was verified.'
          : this.engine.live
            ? call.tool === 'lapse.categories'
              ? 'Which date and category should I use? Review the details below.'
              : 'Here are your Lapse results.'
            : 'Here are the results from mock Lapse.',
        denied: 'Check permissions in Settings → Lapse first.',
        failed:
          activity.code === 'PLUGIN_CONNECTION'
            ? 'Please reconnect Lapse in Settings.'
            : 'Lapse could not complete this request.',
        running: 'The tool request is already being processed.',
        cancelled: 'The tool request was cancelled.',
        expired: 'The confirmation expired.',
        ambiguous: 'The outcome could not be verified. Check the item before trying again.',
      }[activity.state];
      return { text, activity };
    } catch (error) {
      if (signal.aborted || error instanceof AiFailure) throw new AiFailure('AI_CANCELLED');
      return {
        text:
          error instanceof ApiError
            ? (error.getResponse() as { message: string }).message
            : 'The Lapse tool is unavailable.',
      };
    }
  }
}
