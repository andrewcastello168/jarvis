export type InterestOption = { name: string; description?: string; exact?: boolean } &
  ({ id: string; candidate?: never } | { candidate: string; id?: never });
export type TopicBatch = { recommended: InterestOption[]; hasMore: boolean; followLimit: number };
export type Catalog = { context: string; pages: TopicBatch[]; index: number };
export const topicKey = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/[\s-]+/gu, '');
export const sameTopic = (a: InterestOption, b: InterestOption) =>
  !!a.id && a.id === b.id || topicKey(a.name) === topicKey(b.name);
export const interestSelection = (item: InterestOption) =>
  item.candidate !== undefined ? { candidate: item.candidate } : { topicId: item.id };

export function toggleTopic(current: InterestOption[], item: InterestOption, limit?: number) {
  if (current.some(row => sameTopic(row, item))) return current.filter(row => !sameTopic(row, item));
  return limit !== undefined && current.length >= limit ? current : [...current, item];
}

// Pages live only as long as the draft. Changing the background discards cached
// pages without disturbing explicit choices, which belong to the parent screen.
export async function openBatch(current: Catalog, context: string, index: number,
  fetchPage: (exclude: string[]) => Promise<TopicBatch>): Promise<Catalog> {
  const pages = current.context === context ? current.pages : [];
  if (pages[index]) return { context, pages, index };
  const result = await fetchPage(pages.flatMap(page => page.recommended.map(item => item.name)));
  if (!result.recommended.length && pages.length) {
    return { context, index: pages.length - 1, pages: [...pages.slice(0, -1), { ...pages[pages.length - 1], hasMore: false }] };
  }
  return { context, pages: [...pages, result], index: pages.length };
}
