import { Inject, Injectable } from '@nestjs/common';
import type { Knex } from 'knex';
import { CONFIG, DB, type Config } from '../config';
import { AiFailure, failures } from '../ai/contracts';
import { BrainService } from '../ai/service';
import { ContextService } from './context';
import { conflict, cutoff, like, lockOwner, pageSize, privacyFor, unavailable, type ChatRow, type MessageRow } from './types';
import { PluginService } from '../plugins/service';
import { eligibleMemory } from './extraction-policy';

export type ChatInput = { conversationId: string; requestId: string } & ({ message: string } | { retryOf: string });

function publicChat(row: ChatRow) {
  return { id: row.id, title: row.title, channel: row.channel, archivedAt: row.archived_at, updatedAt: row.last_activity_at };
}

function publicTurn(reply: MessageRow, prompt: MessageRow) {
  const code = reply.error_code && Object.hasOwn(failures, reply.error_code) ? reply.error_code as keyof typeof failures : null;
  const error = code ? new AiFailure(code) : null;
  return {
    id: reply.request_id!, promptId: prompt.id, prompt: prompt.body!, response: reply.body ?? '', date: prompt.created_at, status: reply.status,
    error: error ? { code: error.code, message: error.message, retryable: error.retryable } : undefined,
    model: reply.model_id, channel: reply.channel, localOnly: reply.local_only,
  };
}

@Injectable()
export class ConversationService {
  constructor(@Inject(DB) private readonly db: Knex, private readonly brain: BrainService, private readonly context: ContextService, private readonly plugins: PluginService, @Inject(CONFIG) private readonly config: Config) {}

  async list(userId: string, filter: { q?: string; archived?: boolean; offset?: number; channel?: ChatRow['channel'] }) {
    const since = cutoff(await privacyFor(this.db, userId));
    const query = this.db<ChatRow>('jarvis_conversations').where({ user_id: userId }).where('last_activity_at', '>=', since);
    if (filter.archived) query.whereNotNull('archived_at');
    else query.whereNull('archived_at');
    if (filter.channel) query.where('channel', filter.channel);
    if (filter.q) query.whereILike('title', like(filter.q));
    const [rows, count] = await Promise.all([
      query.orderBy('last_activity_at', 'desc').orderBy('id').offset(filter.offset ?? 0).limit(pageSize + 1),
      this.db('jarvis_conversations').where({ user_id: userId }).where('last_activity_at', '<', since).count('* as count').first(),
    ]);
    return { items: rows.slice(0, pageSize).map(publicChat), hasMore: rows.length > pageSize, expired: Number(count?.count ?? 0) };
  }

  async create(userId: string, title?: string, channel: ChatRow['channel'] = 'text') {
    return this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const count = await tx('jarvis_conversations').where({ user_id: userId }).count('* as count').first();
      if (Number(count?.count) >= 500) throw conflict('Delete an old conversation before creating another.');
      const [row] = await tx<ChatRow>('jarvis_conversations').insert({ user_id: userId, channel, ...(title ? { title } : {}) }).returning('*');
      return publicChat(row);
    });
  }

  private async recover(db: Knex, userId: string, conversationId: string) {
    await db<MessageRow>('jarvis_messages').where({ user_id: userId, conversation_id: conversationId, status: 'generating' })
      .where('lease_until', '<=', new Date()).update({ status: 'interrupted', error_code: 'AI_TIMEOUT', finished_at: new Date() });
  }

  async read(userId: string, id: string, before?: number) {
    const since = cutoff(await privacyFor(this.db, userId));
    const chat = await this.db<ChatRow>('jarvis_conversations').where({ user_id: userId, id }).where('last_activity_at', '>=', since).first();
    if (!chat) throw unavailable();
    await this.recover(this.db, userId, id);
    const scope = { user_id: userId, conversation_id: id };
    const query = this.db<MessageRow>('jarvis_messages').where({ ...scope, role: 'assistant' });
    if (before) query.where('sequence', '<', before);
    const replies = await query.orderBy('sequence', 'desc').limit(pageSize + 1);
    const page = replies.slice(0, pageSize).reverse();
    const prompts = page.length ? await this.db<MessageRow>('jarvis_messages').where(scope).whereIn('id', page.map(row => row.reply_to!)) : [];
    const activity = await this.plugins.conversationViews(userId, id, page.filter(row => row.local_only).map(row => row.id));
    const turns = page.flatMap(reply => {
      const prompt = prompts.find(row => row.id === reply.reply_to);
      return prompt ? [{ ...publicTurn(reply, prompt), activity: activity.get(reply.id) }] : [];
    });
    const memory = await this.db.raw<{ rows: [{ active: string; suggested: string; processing: boolean }] }>(`
      select count(distinct p.memory_id) filter (where r.status = 'active') as active,
             count(distinct p.memory_id) filter (where r.status = 'candidate') as suggested,
             coalesce(bool_or(m.extraction_state in ('pending', 'processing')), false) as processing
      from jarvis_messages m
      left join jarvis_memory_provenance p on p.user_id = m.user_id and p.message_id = m.id
      left join jarvis_memories r on r.user_id = m.user_id and r.id = p.memory_id
      where m.user_id = ? and m.conversation_id = ? and m.role = 'user'
    `, [userId, id]);
    const { active, suggested, processing } = memory.rows[0];
    return { ...publicChat(chat), turns, before: replies.length > pageSize ? page[0].sequence : null,
      memory: { active: Number(active), suggested: Number(suggested), processing } };
  }

  async patch(userId: string, id: string, input: { title?: string; archived?: boolean }) {
    const since = cutoff(await privacyFor(this.db, userId));
    const now = new Date();
    const [row] = await this.db<ChatRow>('jarvis_conversations').where({ user_id: userId, id }).where('last_activity_at', '>=', since)
      .update({ title: input.title, archived_at: input.archived === undefined ? undefined : input.archived ? now : null, updated_at: now }).returning('*');
    if (!row) throw unavailable();
    return publicChat(row);
  }

  async remove(userId: string, id?: string) {
    return this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const chats = tx<ChatRow>('jarvis_conversations').where({ user_id: userId });
      if (id) chats.where({ id });
      else chats.where('last_activity_at', '<', cutoff(await privacyFor(tx, userId)));
      const removed = await chats.delete();
      if (id && !removed) throw unavailable();
      await tx('jarvis_memories as m').where({ 'm.user_id': userId, 'm.status': 'candidate', 'm.origin': 'automatic' })
        .whereNotExists(tx('jarvis_memory_provenance as p').select(1).whereRaw('p.memory_id = m.id')).delete();
      return removed;
    });
  }

  async start(userId: string, input: ChatInput, localOnly = false) {
    return this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const privacy = await privacyFor(tx, userId);
      const chat = await tx<ChatRow>('jarvis_conversations').where({ user_id: userId, id: input.conversationId })
        .where('last_activity_at', '>=', cutoff(privacy)).forUpdate().first();
      if (!chat) throw unavailable();
      const scope = { user_id: userId, conversation_id: chat.id };
      const messages = () => tx<MessageRow>('jarvis_messages');
      if (await messages().where({ user_id: userId, request_id: input.requestId }).first('id')) throw new AiFailure('AI_DUPLICATE_REQUEST', true);
      await this.recover(tx, userId, chat.id);
      if (chat.archived_at) throw conflict('Restore this conversation before sending a message.');
      const latest = await messages().where(scope).orderBy('sequence', 'desc').first();
      if (latest?.status === 'generating') throw conflict('A response is already being generated.');
      if ((latest?.sequence ?? 0) >= 1998) throw conflict('This conversation is full. Start a new conversation.');
      let sequence = latest?.sequence ?? 0;
      let prompt: MessageRow;
      if ('retryOf' in input) {
        if (!latest || latest.request_id !== input.retryOf || !latest.reply_to || latest.status === 'completed') {
          throw conflict('Only the latest unfinished response can be retried.');
        }
        const previous = await messages().where({ ...scope, id: latest.reply_to, role: 'user' }).first();
        if (!previous) throw unavailable();
        prompt = previous;
      } else {
        [prompt] = await messages().insert({ ...scope, role: 'user', body: input.message, local_only: localOnly,
          channel: chat.channel, sequence: ++sequence }).returning('*');
      }
      const now = new Date();
      const timeout = this.brain.route('assistant_chat')?.timeoutMs ?? 15000;
      const [reply] = await messages().insert({
        ...scope, role: 'assistant', local_only: prompt.local_only, channel: chat.channel, sequence: ++sequence, reply_to: prompt.id,
        request_id: input.requestId, status: 'generating', lease_until: new Date(+now + timeout + 20000),
      }).returning('*');
      const firstTitle = Array.from(prompt.body!).slice(0, 70).join('').replace(/\s+/gu, ' ').trim();
      await tx<ChatRow>('jarvis_conversations').where({ user_id: userId, id: chat.id }).update({
        last_activity_at: now, updated_at: now, title: !latest && chat.title === 'New conversation' ? firstTitle : chat.title,
      });
      return { prompt, reply };
    });
  }

  async prepare(userId: string, attempt: Awaited<ReturnType<ConversationService['start']>>, signal: AbortSignal) {
    const { prompt, reply } = attempt;
    if (prompt.local_only) throw new AiFailure('AI_CANCELLED');
    const bound = this.brain.route('assistant_chat')?.maxInputTokens ?? 0;
    const context = await this.context.forChat(userId, reply.conversation_id, prompt, bound);
    const run = await this.brain.chat(userId, reply.request_id!, context.messages, signal);
    return { run, sources: context.sources };
  }

  async finishLocal(attempt: Awaited<ReturnType<ConversationService['start']>>, text: string) {
    return this.db<MessageRow>('jarvis_messages')
      .where({ id: attempt.reply.id, user_id: attempt.reply.user_id, local_only: true, status: 'generating' })
      .update({ status: 'completed', body: text, finished_at: new Date() });
  }

  async finish(attempt: Awaited<ReturnType<ConversationService['start']>>,
    result: { text: string; model: { provider: string; id: string } } | AiFailure) {
    const { prompt, reply } = attempt;
    const now = new Date();
    const scope = { user_id: reply.user_id, conversation_id: reply.conversation_id };
    const updated = await this.db.transaction(async tx => {
      const messages = () => tx<MessageRow>('jarvis_messages');
      const row = messages().where({ ...scope, id: reply.id, status: 'generating' });
      if (result instanceof AiFailure) {
        return row.update({
          status: result.code === 'AI_CANCELLED' ? 'cancelled' : result.code === 'AI_TIMEOUT' ? 'interrupted' : 'failed',
          error_code: result.code, finished_at: now,
        });
      }
      const changed = await row.update({
        status: 'completed', body: result.text, provider_key: result.model.provider, model_id: result.model.id, finished_at: now,
      });
      if (changed && !this.config.serverless && this.brain.canRun('memory_extraction') && eligibleMemory(prompt.body!)) {
        const privacy = await privacyFor(tx, reply.user_id);
        if (privacy.automaticMemory === true && privacy.personalization !== false) {
          await messages().where({ ...scope, id: prompt.id, extraction_state: 'none' })
            .update({ extraction_state: 'pending', extraction_after: new Date(+now + 1500) });
        }
      }
      return changed;
    });
    return !!updated;
  }
}
