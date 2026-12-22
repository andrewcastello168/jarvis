import type { Model } from './config';

export type Bid = Pick<Model, 'inputMicrosPerMillion' | 'outputMicrosPerMillion'>;

// JARVIS spending limits for newly added models, not quotes from the marketplace.
export const inferhubBidDefaults: Bid = {
  inputMicrosPerMillion: 200_000,
  outputMicrosPerMillion: 800_000,
};

export function inferhubBids(limit: Bid): Bid[] {
  const bids: Bid[] = [];
  for (const divisor of [20, 4, 2, 1]) {
    const input = Math.max(1, Math.floor(limit.inputMicrosPerMillion / divisor));
    const output = Math.max(1, Math.floor(limit.outputMicrosPerMillion / divisor));
    const last = bids.at(-1);
    if (last?.inputMicrosPerMillion === input && last.outputMicrosPerMillion === output) continue;
    bids.push({ inputMicrosPerMillion: input, outputMicrosPerMillion: output });
  }
  return bids;
}
