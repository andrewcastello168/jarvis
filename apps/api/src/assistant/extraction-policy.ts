import { createHash } from 'node:crypto';
import type { Knex } from 'knex';
import { z } from 'zod';
import type { Kind, MemoryRow } from './types.js';

const subjects = [
  'gardening', 'watercolor', 'photography', 'drawing', 'pottery', 'knitting', 'origami', 'cooking', 'baking',
  'cycling', 'hiking', 'running', 'swimming', 'chess', 'jazz', 'classical music', 'piano', 'guitar',
  'spanish', 'english', 'french', 'japanese', 'indonesian', 'typescript', 'javascript', 'python', 'rust',
  'postgresql', 'react', 'dark mode', 'light mode', 'bullet points', 'short replies', 'detailed replies',
];
const expression = new RegExp('^((?:remember that |forget that )?i (like|enjoy|prefer|dislike|use|know|am learning) (' + subjects.join('|') + '))[.!]?$', 'i');
export function eligibleMemory(message: string) {
  const match = expression.exec(message.trim());
  if (!match) return null;
  const evidence = match[1];
  const verb = match[2].toLowerCase();
  const key = match[3].toLowerCase();
  const archiveRequested = /^forget that /i.test(evidence);
  const kind = ['use', 'know', 'am learning'].includes(verb) ? 'skill' : 'preference';
  const stance = verb === 'like' || verb === 'enjoy' ? 'likes' : verb;
  return { evidence, key, kind, stance, archiveRequested } as const;
}

export const normalizeMemory = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const digest = (owner: string, purpose: string, text: string) => createHash('sha256')
  .update(JSON.stringify([owner, purpose, normalizeMemory(text)])).digest('hex');

export function memoryIdentity(userId: string, kind: Kind, body: string, key?: string) {
  return {
    canonical_key: digest(userId, kind, key ?? eligibleMemory(body)?.key ?? body),
    fingerprint: digest(userId, 'body', body),
  };
}

export async function suppressedEvidence(db: Knex, userId: string, entries: { id: string; body: string | null }[]) {
  const eligible = entries.flatMap(entry => {
    const match = eligibleMemory(entry.body ?? '');
    return match ? [{ id: entry.id, kind: match.kind, ...memoryIdentity(userId, match.kind, match.evidence, match.key) }] : [];
  });
  if (!eligible.length) return new Set<string>();
  const suppressed = await db<MemoryRow>('jarvis_memories').where({ user_id: userId, status: 'superseded' }).where(builder => {
    builder.whereIn('fingerprint', eligible.map(row => row.fingerprint))
      .orWhere(inner => inner.where({ origin: 'deleted' }).whereIn('canonical_key', eligible.map(row => row.canonical_key)));
  }).select('origin', 'fingerprint', 'canonical_key');
  return new Set(eligible.filter(entry => suppressed.some(row => row.fingerprint === entry.fingerprint ||
    (row.origin === 'deleted' && row.canonical_key === entry.canonical_key))).map(entry => entry.id));
}

export const decision = z.strictObject({
  action: z.enum(['CREATE', 'UPDATE', 'MERGE', 'SKIP', 'ARCHIVE']),
  confidence: z.number().min(0).max(1),
  evidence: z.string().max(160),
});
export type Decision = z.output<typeof decision>;
export const extractionOutput = {
  name: 'jarvis_memory_decision',
  schema: {
    type: 'object', additionalProperties: false, required: ['action', 'confidence', 'evidence'],
    properties: {
      action: { type: 'string', enum: ['CREATE', 'UPDATE', 'MERGE', 'SKIP', 'ARCHIVE'] },
      confidence: { type: 'number', minimum: 0, maximum: 1 }, evidence: { type: 'string', maxLength: 160 },
    },
  },
  validate: (value: unknown) => decision.safeParse(value).success,
};
