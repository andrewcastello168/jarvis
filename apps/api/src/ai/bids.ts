import type { Model } from './config.js';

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

// A local reservation for Standard mode, never a quote or a price sent on the wire.
// Use higher published rates when available. A provider can charge above this reserve.
export function standardReserveRates(quote?: { input: number; output: number }): Bid {
  const rate = (usd: number | undefined, floor: number) =>
    usd !== undefined && Number.isFinite(usd) ? Math.max(floor, Math.ceil(usd * 1_000_000)) : floor;
  return {
    inputMicrosPerMillion: rate(quote?.input, inferhubBidDefaults.inputMicrosPerMillion),
    outputMicrosPerMillion: rate(quote?.output, inferhubBidDefaults.outputMicrosPerMillion),
  };
}
