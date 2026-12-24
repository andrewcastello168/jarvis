import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { DB } from '../config.js';
import { decision, eligibleMemory, memoryIdentity, normalizeMemory, type Decision } from './extraction-policy.js';
import { conflict, cutoff, like, lockOwner, pageSize, privacyFor, unavailable, type Kind, type MemoryRow, type MessageRow } from './types.js';

const near = (left: string, right: string) => {
  const aStatement = eligibleMemory(left);
  const bStatement = eligibleMemory(right);
  if (aStatement && bStatement) return aStatement.key === bStatement.key && aStatement.stance === bStatement.stance;
  if (/\b(?:no|not|never|dislike|avoid|hate)\b/i.test(left) !== /\b(?:no|not|never|dislike|avoid|hate)\b/i.test(right)) return false;
  const a = new Set(normalizeMemory(left).split(' '));
  const b = new Set(normalizeMemory(right).split(' '));
  return Math.min(a.size, b.size) >= 4 && [...a].filter(word => b.has(word)).length / new Set([...a, ...b]).size >= 0.8;
};

function publicMemory(row: MemoryRow) {
  return {
    id: row.id, kind: row.kind, content: row.body, origin: row.origin, status: row.status, revision: row.revision,
    proposedAction: row.proposed_action, confirmedAt: row.confirmed_at, expiresAt: row.expires_at, updatedAt: row.updated_at,
  };
}

type Draft = { kind: Kind; content: string; key?: string; expiresAt?: string | null };
type Update = Partial<Draft> & { action?: 'confirm' | 'archive' | 'restore' };

@Injectable()
export class MemoryService {
  constructor(@Inject(DB) private readonly db: Knex) {}

  async list(userId: string, filter: { q?: string; kind?: Kind; status?: 'candidate' | 'active' | 'archived'; offset?: number }) {
    const query = this.db<MemoryRow>('jarvis_memories').where({ user_id: userId, status: filter.status ?? 'active' })
      .whereNotNull('body');
    if (filter.kind) query.where({ kind: filter.kind });
    if (filter.q) query.whereILike('body', like(filter.q));
    const [rows, count] = await Promise.all([
      query.orderBy('updated_at', 'desc').orderBy('id').offset(filter.offset ?? 0).limit(pageSize + 1),
      this.db('jarvis_memories').where({ user_id: userId, status: 'candidate' }).count('* as count').first(),
    ]);
    return { items: rows.slice(0, pageSize).map(publicMemory), hasMore: rows.length > pageSize, pending: Number(count?.count ?? 0) };
  }

  private async find(db: Knex, userId: string, id: string) {
    const row = await db<MemoryRow>('jarvis_memories').where({ user_id: userId, id })
      .whereIn('status', ['active', 'archived', 'candidate']).whereNotNull('body').first();
    if (!row) throw unavailable();
    return row;
  }

  async read(userId: string, id: string) {
    const row = await this.find(this.db, userId, id);
    const [revisions, provenance] = await Promise.all([
      this.db<MemoryRow>('jarvis_memories').where({ user_id: userId, lineage_id: row.lineage_id, status: 'superseded' })
        .whereNotNull('body').orderBy('revision', 'desc').limit(pageSize),
      this.db('jarvis_memory_provenance as p')
        .join('jarvis_messages as m', 'p.message_id', 'm.id')
        .join('jarvis_conversations as c', 'm.conversation_id', 'c.id')
        .where({ 'p.user_id': userId, 'p.memory_id': id, 'm.role': 'user', 'c.user_id': userId })
        .where('c.last_activity_at', '>=', cutoff(await privacyFor(this.db, userId)))
        .orderBy('p.created_at', 'desc').limit(pageSize)
        .select({ conversationId: 'c.id', title: 'c.title', message: 'm.body', date: 'm.created_at' }),
    ]);
    return { ...publicMemory(row), provenance, revisions: revisions.map(publicMemory) };
  }

  private async hasCapacity(tx: Knex.Transaction, userId: string) {
    const count = await tx('jarvis_memories').where({ user_id: userId }).count('* as count').first();
    return Number(count?.count) < 5000;
  }

  async add(userId: string, input: Draft) {
    return this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const identity = memoryIdentity(userId, input.kind, input.content, input.key);
      if (await tx('jarvis_memories').where({ user_id: userId, status: 'active' }).where(builder => {
        builder.where({ kind: input.kind, canonical_key: identity.canonical_key }).orWhere({ fingerprint: identity.fingerprint });
      }).first('id')) throw conflict('A matching memory already exists. Edit it to make a correction.');
      if (!await this.hasCapacity(tx, userId)) throw conflict('This account has reached its memory history limit.');
      const [row] = await tx<MemoryRow>('jarvis_memories').insert({
        user_id: userId, lineage_id: randomUUID(), kind: input.kind, ...identity, body: input.content, status: 'active',
        origin: 'manual', confirmed_at: new Date(), expires_at: input.expiresAt ? new Date(input.expiresAt) : null,
      }).returning('*');
      return publicMemory(row);
    });
  }

  async patch(userId: string, id: string, input: Update) {
    return this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const memories = () => tx<MemoryRow>('jarvis_memories').where({ user_id: userId });
      const row = await this.find(tx, userId, id);
      const now = new Date();
      if (input.action === 'archive') {
        await this.suppressMessages(tx, userId, [id]);
        const [updated] = await memories().where({ id }).update({ status: 'archived', updated_at: now }).returning('*');
        return publicMemory(updated);
      }
      if ((input.action === 'confirm' && row.status !== 'candidate') ||
        (input.action === 'restore' && (row.status !== 'archived' || row.proposed_action === 'ARCHIVE'))) {
        throw conflict('This memory no longer needs that action.');
      }
      const kind = input.kind ?? row.kind;
      const body = input.content ?? row.body!;
      const identity = memoryIdentity(userId, kind, body, input.key);
      if (input.key === undefined && kind === row.kind) identity.canonical_key = row.canonical_key;
      const current = await memories().where({ kind, canonical_key: identity.canonical_key, status: 'active' }).whereNot({ id }).first();
      const original = current ?? row;
      if (current && row.status !== 'candidate') throw conflict('A different confirmed memory already uses this identity.');
      if (input.action === 'confirm' && row.proposed_action === 'ARCHIVE') {
        if (!current) throw conflict('The matching confirmed memory is no longer active.');
        await this.suppressMessages(tx, userId, [current.id, id]);
        const [archived] = await memories().where({ id: current.id }).update({ status: 'archived', updated_at: now }).returning('*');
        await memories().where({ id }).delete();
        return publicMemory(archived);
      }
      const expiresAt = input.expiresAt === undefined ? row.expires_at : input.expiresAt ? new Date(input.expiresAt) : null;
      if (!input.action && row.status === 'candidate') throw conflict('Confirm this proposed memory to edit it.');
      const changed = body !== row.body || kind !== row.kind || identity.canonical_key !== row.canonical_key || !!current;
      if (!changed) {
        const [updated] = await memories().where({ id }).update({
          status: input.action ? 'active' : row.status, confirmed_at: input.action ? now : row.confirmed_at,
          expires_at: expiresAt, updated_at: now,
        }).returning('*');
        return publicMemory(updated);
      }

      if (!await this.hasCapacity(tx, userId)) throw conflict('This account has reached its memory history limit.');
      const versions = await memories().where({ lineage_id: original.lineage_id }).max<{ max: number }[]>('revision as max').first();
      let revision = Number(versions?.max ?? 0) + 1;
      await memories().whereIn('id', Array.from(new Set([row.id, original.id]))).update({ status: 'superseded', updated_at: now });
      if (original.lineage_id !== row.lineage_id) {
        await memories().where({ id: row.id }).update({ lineage_id: original.lineage_id, revision: revision++ });
      }
      await this.suppressMessages(tx, userId, [original.id]);
      const [updated] = await tx<MemoryRow>('jarvis_memories').insert({
        user_id: userId, lineage_id: original.lineage_id, kind, ...identity, body,
        status: input.action || row.status === 'active' ? 'active' : 'archived', origin: 'manual',
        revision, confirmed_at: now, expires_at: expiresAt,
      }).returning('*');
      if (body === row.body && row.id !== original.id) {
        const sources = await tx('jarvis_memory_provenance').where({ user_id: userId, memory_id: row.id }).pluck('message_id');
        if (sources.length) await tx('jarvis_memory_provenance').insert(sources.map(message_id => ({
          user_id: userId, memory_id: updated.id, message_id,
        })));
      }
      return publicMemory(updated);
    });
  }

  private suppressMessages(tx: Knex.Transaction, userId: string, memoryIds: string[]) {
    return tx<MessageRow>('jarvis_messages').where({ user_id: userId, role: 'user' })
      .whereIn('id', tx('jarvis_memory_provenance').where({ user_id: userId }).whereIn('memory_id', memoryIds).select('message_id'))
      .update({ context_suppressed: true });
  }

  async clear(userId:string) {
    await this.db.transaction(async tx=>{
      await lockOwner(tx,userId);
      await tx('jarvis_messages').where({user_id:userId}).whereIn('extraction_state',['pending','processing'])
        .update({extraction_state:'skipped',extraction_after:null});
      const entries=tx('jarvis_memories').where({user_id:userId});
      const ids=await entries.clone().pluck('id');
      for(let i=0;i<ids.length;i+=500) await this.suppressMessages(tx,userId,ids.slice(i,i+500));
      await tx('jarvis_memory_provenance').where({user_id:userId}).delete();
      await entries.update({body:null,status:'superseded',origin:'deleted',proposed_action:null,confirmed_at:null,expires_at:null,updated_at:new Date()});
    });
  }

  async remove(userId: string, id: string) {
    await this.db.transaction(async tx => {
      await lockOwner(tx, userId);
      const row = await this.find(tx, userId, id);
      const entries = tx<MemoryRow>('jarvis_memories').where({ user_id: userId, lineage_id: row.lineage_id });
      const versions = await entries.clone().pluck('id');
      await this.suppressMessages(tx, userId, versions);
      await tx('jarvis_memory_provenance').where({ user_id: userId }).whereIn('memory_id', versions).delete();
      await entries.update({
        body: null, status: 'superseded', origin: 'deleted', proposed_action: null, confirmed_at: null, expires_at: null,
        updated_at: new Date(),
      });
      // Other pending proposals for the same canonical subject must not silently restore it.
      const pending = await tx<MemoryRow>('jarvis_memories').where({ user_id: userId, kind: row.kind, canonical_key: row.canonical_key, status: 'candidate' }).pluck('id');
      if (pending.length) {
        await this.suppressMessages(tx, userId, pending);
        await tx('jarvis_memory_provenance').where({ user_id: userId }).whereIn('memory_id', pending).delete();
        await tx<MemoryRow>('jarvis_memories').where({ user_id: userId }).whereIn('id', pending)
          .update({ body: null, status: 'superseded', origin: 'deleted', proposed_action: null, confirmed_at: null, expires_at: null });
      }
    });
  }

  async extractionHint(userId: string, match: NonNullable<ReturnType<typeof eligibleMemory>>) {
    const identity = memoryIdentity(userId, match.kind, match.evidence, match.key);
    const existing = await this.db<MemoryRow>('jarvis_memories').where({
      user_id: userId, kind: match.kind, canonical_key: identity.canonical_key, status: 'active',
    }).first('body');
    if (match.archiveRequested) return existing ? 'archive' : 'skip';
    if (!existing?.body) return 'new';
    return near(existing.body, match.evidence) ? 'equivalent' : 'different';
  }

  async apply(tx: Knex.Transaction, source: MessageRow, output: Decision) {
    const userId = source.user_id;
    const match = eligibleMemory(source.body ?? '');
    const privacy = await privacyFor(tx, userId, true);
    if (!match || output.action === 'SKIP' || output.evidence !== match.evidence ||
      (output.action === 'ARCHIVE') !== match.archiveRequested ||
      privacy.personalMemory===false || privacy.automaticMemory !== true || privacy.personalization === false) return;
    const owner = tx<MemoryRow>('jarvis_memories').where({ user_id: userId });
    const identity = memoryIdentity(userId, match.kind, match.evidence, match.key);
    const related = await owner.clone().where(builder => {
      builder.where({ kind: match.kind, canonical_key: identity.canonical_key }).orWhere({ fingerprint: identity.fingerprint });
    }).orderBy('updated_at', 'desc').orderBy('id');
    if (related.some(row => row.origin === 'deleted' || (row.status === 'superseded' && row.fingerprint === identity.fingerprint))) return;
    const duplicate = related.find(row => row.status !== 'superseded' && row.body &&
      (row.fingerprint === identity.fingerprint || near(row.body, match.evidence)));
    if (duplicate?.status === 'archived' || (output.action === 'ARCHIVE' && !related.some(row => row.status === 'active'))) return;
    const effective = related.find(row => row.status === 'active');
    const proof = (memoryId: string) => tx('jarvis_memory_provenance').insert({
      user_id: userId, memory_id: memoryId, message_id: source.id,
    }).onConflict(['memory_id', 'message_id']).ignore();
    if (duplicate && output.action !== 'ARCHIVE') {
      await proof(duplicate.id);
      return;
    }

    if (!await this.hasCapacity(tx, userId)) return;
    // A preference about an authoritative interest is already represented in Personal.
    const interest = await tx('jarvis_interests').where({ user_id: userId, normalized_topic: match.key }).first('id');
    if (interest && !effective) return;
    const confirmed = !related.length && output.action === 'CREATE' && match.kind === 'preference' &&
      privacy.memoryAutoConfirm === true && output.confidence >= 0.95 && !/^i dislike /i.test(match.evidence);
    const [memory] = await tx<MemoryRow>('jarvis_memories').insert({
      user_id: userId, lineage_id: randomUUID(), kind: match.kind, ...identity, body: match.evidence,
      status: confirmed ? 'active' : 'candidate', origin: 'automatic', proposed_action: output.action,
      confirmed_at: confirmed ? new Date() : null,
    }).returning('*');
    await proof(memory.id);
  }
}

export function validateDecision(output: unknown) { return decision.parse(output); }
