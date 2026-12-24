import { normalized, words } from '../radar/candidates.js';

// Reserved operator evidence. Automatic relevance checks may only supply keywords.
export const curatedFeed = 'catalog:whole-feed';
export const dedicatedFeed = 'operator:whole-feed';
export type Topic = { id: string; name: string; normalized_name: string; description: string; keywords: string[]; facets: string[];
  language: string | null; master?: boolean; expansion_status: string; expansion_version: number };
export type Review = { endpoint: string; name: string; evidence: string[] };
export type Checkpoint = { id: string; result?: unknown };
export type Job = { key: string; kind: 'resolve' | 'coverage'; label: string | null; topic_id: string | null;
  requested_by: string | null; revision: string; lease_token: string | null; lease_until: Date | null; next_at: Date;
  outbound_host: string | null; outbound_until: Date | null;
  state: string; coverage: string; failures: number; checkpoints: Record<string, Checkpoint>; review: Review[]; choices: string[];
  updated_at: Date; history: { state: string; at: string }[] };
export type Subscription = { id: string; user_id: string; topic: string | null; normalized_topic: string | null;
  source_id: string | null; priority: number; enabled: boolean; topic_id: string | null; discovery_key: string | null };

const confidential = /\b(private|confidential|internal|secret|password|passcode|token|credential|medical|diagnosis|cancer|pregnan\w*|religion|sexual\w*|politic\w*|salary|bank|account|address|employee|employer|company|project|kanker|agama|politik|rahasia|sandi|hamil|medis|alamat|gaji|rekening|perusahaan|proyek)\b/iu;
export function publicPhrase(value: string) {
  const phrase = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (phrase.length < 2 || phrase.length > 80 || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .&'+()-]*$/u.test(phrase) ||
    /\b\d{5,}\b|\b[\da-f]{16,}\b|\b\S{30,}\b|\b(?:api|access) key\b|\b(?:my|our|saya|kami)\b/i.test(phrase) ||
    confidential.test(phrase) || !words(phrase).length || words(phrase).length > 8) return null;
  return phrase;
}
export const resolutionKey = (label: string) => 'resolve:' + normalized(label);
export const coverageKey = (id: string) => 'topic:' + id;
export const cooldownMs = 24 * 60 * 60 * 1000;
export function corroboratedAlias(input: string, candidate: string) {
  const left = normalized(input).split(' ');
  const right = normalized(candidate).split(' ');
  return left.length === right.length && left.length > 1 && left.some((word, i) => word === right[i]) &&
    left.every((word, i) => word === right[i] || (Math.min(word.length, right[i].length) >= 3 &&
      Math.min(word.length, right[i].length) <= 4 && (word.startsWith(right[i]) || right[i].startsWith(word))));
}
