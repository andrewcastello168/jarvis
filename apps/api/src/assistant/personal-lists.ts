import type { Knex } from 'knex';

// Ask for a collection by name, even when the user does not know a single entry in it.
export function personalLists(message: string) {
  const text = message.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  // Keep news, recommendations and instructions on the ordinary retrieval path.
  if (
    /\b(?:news|latest|updates?|headlines|articles?|berita|terbaru|artikel|rekomendasi|should i follow|how do i follow|follow[ -]?up)\b/.test(
      text,
    )
  )
    return null;
  const interests =
    /\b(?:hobi|hobby|minat|kegemaran)\s*(?:saya|aku|gue|gw|gua|ku)\b/.test(text) ||
    /\b(?:my (?:own )?(?:hobbies|hobby|interests)|what (?:am i into|do i (?:like|enjoy)))\b/.test(text) ||
    /\b(?:saya|aku|gue|gw|gua) (?:suka|hobi|minat) apa\b/.test(text);
  const external =
    /\b(?:instagram|ig|social media|sosmed|tiktok|twitter|youtube|akun|accounts?|people|who|siapa)\b/.test(text);
  const asksForFollows =
    /\b(?:saya|aku|gue|gw|gua|ku) (?:ada |lagi |udah |sudah |sedang )?(?:follow|ikuti|mengikuti|langganan|pantau)\b/.test(
      text,
    ) && /\b(?:apa|mana|daftar|sebutkan|tampilkan|lihat|cek|berapa|list|topik|radar)\b/.test(text);
  const following =
    !external &&
    (asksForFollows ||
      /\b(?:topik|channel) (?:radar )?(?:saya|aku|gue|gw|gua|yang kuikuti)\b/.test(text) ||
      /\bmy (?:followed (?:topics|channels)|radar (?:follows|subscriptions|topics|channels)|watchlist)\b/.test(
        text,
      ) ||
      /\b(?:what|which)(?: (?:radar|topics?|channels?)){0,2} (?:do i follow|am i following|have i followed|am i subscribed to)\b/.test(
        text,
      ) ||
      /\b(?:topics|channels) i (?:am following|follow)\b/.test(text));
  return interests || following ? { interests, following } : null;
}

type Collection = { source: 'interest' | 'watchlist' | 'memory'; values: string[] };
export async function loadPersonalLists(
  db: Knex,
  user: string,
  requested: NonNullable<ReturnType<typeof personalLists>>,
  allowMemory: boolean,
): Promise<Collection[]> {
  const lists: Collection[] = [];
  if (requested.following) {
    // Match /channels even if a followed topic has no feed, publishers or ranked stories.
    const names = await db('jarvis_watchlists as w')
      .join('jarvis_topics as t', 't.id', 'w.topic_id')
      .where({ 'w.user_id': user, 'w.enabled': true })
      .distinct('t.name')
      .orderBy('t.name');
    lists.push({ source: 'watchlist', values: names.map((row) => row.name) });
  }
  if (requested.interests) {
    const profile = await db('jarvis_profiles as p')
      .where('p.user_id', user)
      .first(db.raw("to_jsonb(p)->'other_interests' as interests"));
    const interests: string[] = await db('jarvis_interests')
      .where({ user_id: user, active: true })
      .orderBy('priority', 'desc')
      .orderBy('topic')
      .limit(40)
      .pluck('topic');
    const distinct = new Map<string, string>();
    for (const name of [...(profile?.interests ?? []), ...interests]) {
      distinct.set(name.normalize('NFKC').trim().toLowerCase(), name);
    }
    lists.push({ source: 'interest', values: [...distinct.values()] });
    if (allowMemory) {
      const notes = await db('jarvis_memories')
        .where({ user_id: user, status: 'active' })
        .whereNotNull('confirmed_at')
        .whereNotNull('body')
        .where((q) => q.whereNull('expires_at').orWhere('expires_at', '>', db.fn.now()))
        .where((q) =>
          q
            .where('kind', 'interest')
            .orWhere((note) =>
              note
                .whereIn('kind', ['fact', 'preference'])
                .whereRaw('body ~* ?', [
                  '^(hobi(ku)?|minat(ku)?|my (hobby|hobbies|interests)|(?:remember that )?i (like|enjoy)|(?:saya|aku|gue|gw|gua) (?:hobi|gemar|suka))([ :,]|$)',
                ]),
            ),
        )
        .orderBy('confirmed_at', 'desc')
        .orderBy('id')
        .limit(3)
        .pluck('body');
      if (notes.length) lists.push({ source: 'memory', values: notes });
    }
  }
  return lists;
}
