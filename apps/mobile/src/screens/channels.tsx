import { useFocusEffect, useRouter } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, type TextInput, View, useWindowDimensions } from 'react-native';
import {
  BrainCircuit,
  Cpu,
  Cloud,
  CodeXml,
  Database,
  Shield,
  ChartLine,
  Camera,
  HeartPulse,
  Leaf,
  AudioLines,
  Earth,
  BookOpen,
  Radio,
} from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import {
  BackButton,
  Button,
  Copy,
  Sheet,
  Field,
  LoadingView,
  Notice,
  Option,
  PageHeading,
  Screen,
} from '../ui';
import { useAiResource } from './ai';
import { ArticleRow, DataError, type Article, type Page } from './discovery';

import { interestSelection, type InterestOption } from '../topic-batches';

export type Recommendations = { recommended: InterestOption[]; other: InterestOption[] };
export type Channel = {
  id: string;
  topicId: string;
  name: string;
  description: string;
  readiness: 'ready' | 'preparing' | 'empty';
};
type Validation =
  | { outcome: 'REUSE_EXISTING' | 'VALID_NEW_TOPIC'; selection: InterestOption }
  | { outcome: 'AMBIGUOUS'; choices: string[] }
  | { outcome: 'PRIVATE_INTEREST' | 'INVALID' | 'UNRESOLVED' };
export const readiness = {
  ready: 'Updates available',
  preparing: 'Preparing your updates',
  empty: 'No updates available yet',
};
const key = (name: string) => name.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, ' ');
function topicIcon(name: string) {
  const categories: [RegExp, typeof Radio][] = [
    [/artificial|intelligence|learning|\bai\b|gpt|neural/i, BrainCircuit],
    [/cloud|aws|azure/i, Cloud],
    [/software|code|engineer|program|developer|web|javascript|python/i, CodeXml],
    [/security|cyber|privacy/i, Shield],
    [/data|sql|analytics/i, Database],
    [/technolog|comput|hardware|chip/i, Cpu],
    [/financ|econom|business|stock/i, ChartLine],
    [/photo|film|video/i, Camera],
    [/health|sport|fitness/i, HeartPulse],
    [/music|audio/i, AudioLines],
    [/nature|climate|environment/i, Leaf],
    [/news|travel|world/i, Earth],
    [/education|book|read/i, BookOpen],
  ];
  return categories.find(([pattern]) => pattern.test(name))?.[1] ?? Radio;
}

function TopicRow({
  item,
  active,
  disabled,
  toggle,
  open,
  draft,
  removing,
}: {
  item: InterestOption;
  active: boolean;
  disabled?: boolean;
  toggle: () => void;
  open?: () => void;
  draft?: boolean;
  removing?: boolean;
}) {
  const { colors } = useJarvis();
  const { fontScale, width } = useWindowDimensions();
  const Icon = topicIcon(item.name);
  const stacked = fontScale > 1.4 && width < 430;
  const label = removing ? 'Remove' : draft ? (active ? 'Deselect' : 'Select') : active ? 'Unfollow' : 'Follow';
  return (
    <View
      style={{
        flexDirection: stacked ? 'column' : 'row',
        alignItems: stacked ? 'stretch' : 'center',
        gap: 10,
        minHeight: 66,
        paddingVertical: 6,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={(open ? 'View ' : 'Choose ') + item.name}
        onPress={open ?? toggle}
        disabled={!open && disabled}
        style={({ pressed }) => ({
          flex: stacked ? undefined : 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 44,
          opacity: pressed ? 0.6 : 1,
        })}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: colors.accentWash,
          }}
        >
          <Icon size={21} strokeWidth={1.5} color={colors.accent} />
        </View>
        <Copy weight="bold" style={{ flex: 1 }}>
          {item.name}
        </Copy>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label + ' ' + item.name}
        accessibilityState={{ selected: active, disabled }}
        disabled={disabled}
        onPress={toggle}
        style={({ pressed }) => ({
          minHeight: 44,
          justifyContent: 'center',
          width: Math.min(164, 100 * Math.max(1, fontScale)),
          alignSelf: stacked ? 'flex-end' : 'center',
          opacity: pressed ? 0.7 : 1,
        })}
      >
        <View
          style={{
            backgroundColor: active ? colors.surface : colors.accent,
            minHeight: 34,
            padding: 5,
            borderRadius: 10,
            justifyContent: 'center',
          }}
        >
          <Copy
            weight="bold"
            style={{ fontSize: 13, color: active ? colors.ink : colors.onAccent, textAlign: 'center' }}
          >
            {active ? 'Following' : 'Follow'}
          </Copy>
        </View>
      </Pressable>
    </View>
  );
}

export function TopicChips({
  items,
  selected,
  select,
  busy,
  removing,
}: {
  items: InterestOption[];
  selected: (item: InterestOption) => boolean;
  select: (item: InterestOption) => void;
  busy?: boolean;
  removing?: boolean;
}) {
  return (
    <View>
      {items.map((item) => (
        <TopicRow
          key={item.id ?? key(item.name)}
          item={item}
          active={selected(item)}
          draft
          removing={removing}
          disabled={busy}
          toggle={() => select(item)}
        />
      ))}
    </View>
  );
}

export function ChannelPicker({
  recommendations,
  selected,
  select,
  busy,
  children,
  validating,
  open,
  focusSearch,
  onFocused,
}: {
  recommendations?: Recommendations;
  selected: (item: InterestOption) => boolean;
  select: (item: InterestOption) => void;
  busy?: boolean;
  children?: ReactNode;
  validating?: (value: boolean) => void;
  open?: (item: InterestOption) => void;
  focusSearch?: boolean;
  onFocused?: () => void;
}) {
  const { client, online } = useJarvis();
  const searchInput = useRef<React.ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    if (focusSearch) {
      searchInput.current?.focus();
      onFocused?.();
    }
  }, [focusSearch, onFocused]);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ query: string; topics: InterestOption[]; failed?: boolean }>();
  const [message, setMessage] = useState('');
  const [choices, setChoices] = useState<string[]>([]);
  const action = useAction();
  const term = query.trim();
  useEffect(() => {
    validating?.(action.busy);
  }, [validating, action.busy]);
  useEffect(() => {
    if (term.length < 2 || !online) return;
    let active = true;
    const timer = setTimeout(() => {
      void client.request<InterestOption[]>(`/channels/search?q=${encodeURIComponent(term)}`).then(
        (topics) => {
          if (active) setResult({ query: term, topics });
        },
        () => {
          if (active) setResult({ query: term, topics: [], failed: true });
        },
      );
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [client, online, term]);

  const change = (value: string) => {
    setQuery(value);
    setResult(undefined);
    setMessage('');
    setChoices([]);
  };
  const searching = term.length > 1 && online && result?.query !== term;
  const hits = result?.query === term ? result.topics : [];
  const reading = busy || action.busy;
  const add = (name: string) =>
    action.run(async () => {
      setMessage('');
      setChoices([]);
      const outcome = await client.request<Validation>('/channels/validate', { method: 'POST', body: { name } });
      if ('selection' in outcome) {
        if (!selected(outcome.selection)) select(outcome.selection);
        change('');
        return;
      }
      if (outcome.outcome === 'AMBIGUOUS') {
        setMessage('Which topic do you mean?');
        setChoices(outcome.choices);
      } else
        setMessage(
          outcome.outcome === 'PRIVATE_INTEREST'
            ? 'Personal details stay private. Try a public subject you’d like to follow.'
            : outcome.outcome === 'UNRESOLVED'
              ? 'Couldn’t verify this topic. Try a public subject or a different spelling.'
              : 'Try entering a clearer topic.',
        );
    });

  const topics = (items: InterestOption[]) =>
    items.map((item) => {
      const following = selected(item);
      return (
        <TopicRow
          key={item.id ?? key(item.name)}
          item={item}
          active={following}
          toggle={() => select(item)}
          disabled={reading || !online}
          open={open ? () => open(item) : undefined}
        />
      );
    });

  return (
    <View style={styles.stack}>
      <Field
        label=""
        inputRef={searchInput}
        accessibilityLabel="Search or add a topic"
        placeholder={children ? 'Search or add a topic' : 'Search topics'}
        value={query}
        after={query ? <Button label="Clear" kind="quiet" onPress={() => change('')} /> : undefined}
        maxLength={80}
        editable={!action.busy && !busy}
        onChangeText={change}
        returnKeyType="search"
      />
      {!online && <Notice text="Reconnect to search and follow channels." />}
      {searching && <Copy tone="muted">Searching interests…</Copy>}
      {!!term && result?.query === term && result.failed && <Notice text="Search is unavailable. Try again shortly." />}
      {!!hits.length && (
        <Copy tone="muted" weight="bold">
          Matching topics
        </Copy>
      )}
      {!!term &&
        (children ? (
          <TopicChips
            items={hits}
            selected={selected}
            busy={reading || !online}
            select={(item) => {
              select(item);
              change('');
            }}
          />
        ) : (
          topics(hits)
        ))}
      {!term && children}
      {term.length > 1 && !searching && !hits.some((item) => item.exact || key(item.name) === key(term)) && (
        <Button
          accessibilityLabel="Add topic"
          label={action.busy ? 'Checking topic…' : 'Add “' + term + '”'}
          kind="outline"
          disabled={reading || !online}
          onPress={() => add(term)}
        />
      )}
      {!!message && <Notice text={message} />}
      {choices.map((choice) => (
        <Button key={choice} label={choice} kind="outline" disabled={reading || !online} onPress={() => add(choice)} />
      ))}
      {!!action.error && <Notice danger text={action.error} />}
      {!term && recommendations && (
        <>
          {recommendations.recommended.length > 0 && (
            <View>
              <Copy weight="bold" tone="muted">
                Suggested for you
              </Copy>
              {topics(recommendations.recommended)}
            </View>
          )}
          {recommendations.other.length > 0 && (
            <View>
              <Copy weight="bold" tone="muted">
                More topics
              </Copy>
              {topics(recommendations.other)}
            </View>
          )}
        </>
      )}
    </View>
  );
}

export function useChannels() {
  const { client } = useJarvis();
  return useAiResource(useCallback(() => client.request<Channel[]>('/channels'), [client]));
}

// Only refresh visible, pending channels. The server owns all collection work.
export function usePreparingUpdates(preparing: boolean, refresh: () => void) {
  const { online } = useJarvis();
  useFocusEffect(
    useCallback(() => {
      if (!online || !preparing) return;
      const timer = setInterval(refresh, 60_000);
      return () => clearInterval(timer);
    }, [online, preparing, refresh]),
  );
}

function Directory({
  channels,
  explore,
  focusSearch,
  onFocused,
}: {
  focusSearch?: boolean;
  onFocused?: () => void;
  channels: ReturnType<typeof useChannels>;
  explore?: () => void;
}) {
  const router = useRouter();
  const { client, online } = useJarvis();
  const action = useAction();
  const [preview, setPreview] = useState<InterestOption>();
  const [confirm, setConfirm] = useState<Channel>();
  const [pending, setPending] = useState<{ item: InterestOption; active: boolean }>();
  const catalog = useAiResource(
    useCallback(() => client.request<Recommendations>('/channels/recommendations'), [client]),
  );
  usePreparingUpdates(!!channels.data?.some((row) => row.readiness === 'preparing'), channels.retry);
  const followed = (item: InterestOption) =>
    channels.data?.find((row) => row.topicId === item.id || key(row.name) === key(item.name));
  const selected = (item: InterestOption) =>
    pending && key(pending.item.name) === key(item.name) ? pending.active : !!followed(item);
  const open = (item: InterestOption) => {
    const channel = followed(item);
    if (channel) router.push({ pathname: '/channel/[id]', params: { id: channel.id } });
    else setPreview(item);
  };
  function select(item: InterestOption, approved = false) {
    setPreview(undefined);
    const channel = followed(item);
    if (channel && !approved) {
      setConfirm(channel);
      return;
    }
    setConfirm(undefined);
    setPending({ item, active: !channel });
    action.run(async () => {
      try {
        await client.request(channel ? '/channels/' + channel.id : '/channels', {
          method: channel ? 'DELETE' : 'POST',
          body: channel ? undefined : interestSelection(item),
        });
        channels.retry();
      } catch (error) {
        setPending(undefined);
        throw error;
      }
    });
  }
  useEffect(() => {
    setPending(undefined);
  }, [channels.data, channels.error]);
  const disabled = action.busy || !online || !channels.data || !!pending;
  const suggestions =
    catalog.data && [...catalog.data.recommended, ...catalog.data.other].filter((item) => !followed(item)).slice(0, 5);
  return (
    <View style={{ gap: 12 }}>
      {!!action.error && <Notice danger text={action.error} />}
      {!!channels.error && <DataError message={channels.error} retry={channels.retry} />}
      {explore ? (
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Copy tone="muted" weight="bold">
              Your topics
            </Copy>
            <Button label="Add topics" kind="quiet" onPress={explore} />
          </View>
          {!channels.data && !channels.error && <LoadingView />}
          {channels.data?.length === 0 && <Copy tone="muted">Follow a topic to start seeing stories here.</Copy>}
          {channels.data?.map((ch) => {
            const item = { id: ch.topicId, name: ch.name };
            return (
              <TopicRow
                key={ch.id}
                item={item}
                active={selected(item)}
                disabled={disabled}
                open={() => open(item)}
                toggle={() => select(item)}
              />
            );
          })}
          {!!suggestions?.length && (
            <View style={{ marginTop: 22 }}>
              <Copy tone="muted" weight="bold">
                You might also like
              </Copy>
              {suggestions.map((item) => (
                <TopicRow
                  key={item.name}
                  item={item}
                  active={selected(item)}
                  disabled={disabled}
                  open={() => open(item)}
                  toggle={() => select(item)}
                />
              ))}
            </View>
          )}
        </View>
      ) : (
        <ChannelPicker
          recommendations={catalog.data}
          selected={selected}
          select={select}
          busy={disabled}
          open={open}
          focusSearch={focusSearch}
          onFocused={onFocused}
        />
      )}
      {!!catalog.error && <DataError message={catalog.error} retry={catalog.retry} />}
      {!catalog.data && !catalog.error && <LoadingView />}
      {confirm && (
        <Sheet title={'Unfollow ' + confirm.name + '?'} close={() => setConfirm(undefined)}>
          <Copy tone="muted">You’ll stop seeing updates from this topic. Articles you saved will stay in Saved.</Copy>
          <Button
            label="Unfollow"
            kind="danger"
            onPress={() => select({ id: confirm.topicId, name: confirm.name }, true)}
          />
        </Sheet>
      )}
      {preview && (
        <Sheet title={preview.name} close={() => setPreview(undefined)}>
          {!!preview.description && <Copy>{preview.description}</Copy>}
          <Button label="Follow" disabled={disabled} onPress={() => select(preview)} />
        </Sheet>
      )}
    </View>
  );
}
export function Following(props: { channels: ReturnType<typeof useChannels>; explore: () => void }) {
  return <Directory {...props} />;
}
export function Explore(props: {
  focusSearch?: boolean;
  onFocused?: () => void;
  channels: ReturnType<typeof useChannels>;
}) {
  return <Directory {...props} />;
}

function ChannelDetails({ channel }: { channel: Channel }) {
  const { client } = useJarvis();
  const [offset, setOffset] = useState(0);
  const articles = useAiResource(
    useCallback(
      () => client.request<Page<Article>>(`/channels/${channel.id}/articles?limit=12&offset=${offset}`),
      [client, channel.id, offset],
    ),
  );
  return (
    <View style={styles.stack}>
      <Copy tone="muted">{readiness[articles.data?.items.length ? 'ready' : channel.readiness]}</Copy>
      {!!channel.description && <Copy>{channel.description}</Copy>}
      {articles.error ? (
        <DataError message={articles.error} retry={articles.retry} />
      ) : !articles.data ? (
        <LoadingView />
      ) : (
        articles.data.items.map((article) => <ArticleRow key={article.id} article={article} />)
      )}
      {offset > 0 && <Button label="Previous articles" kind="quiet" onPress={() => setOffset(offset - 12)} />}
      {articles.data?.hasMore && <Button label="More articles" kind="quiet" onPress={() => setOffset(offset + 12)} />}
    </View>
  );
}

export function ChannelScreen({ id }: { id: string }) {
  const { client } = useJarvis();
  const channel = useAiResource(
    useCallback(() => client.request<Channel>(`/channels/${encodeURIComponent(id)}`), [client, id]),
  );
  usePreparingUpdates(channel.data?.readiness === 'preparing', channel.retry);
  return (
    <Screen full>
      <PageHeading
        title={channel.data?.id === id ? channel.data.name : 'Channel'}
        back={<BackButton fallback="/radar" />}
      />
      {channel.error ? (
        <DataError message={channel.error} retry={channel.retry} />
      ) : channel.data?.id === id ? (
        <ChannelDetails key={id + channel.data.readiness} channel={channel.data} />
      ) : (
        <LoadingView />
      )}
    </Screen>
  );
}

export function MyInterests() {
  const channels = useChannels();
  const [explore, setExplore] = useState(false);
  return (
    <Screen full>
      <PageHeading title="My Interests" back={<BackButton fallback="/personal" />} />
      <View style={styles.views}>
        <Option label="Following" selected={!explore} onPress={() => setExplore(false)} />
        <Option label="Explore" selected={explore} onPress={() => setExplore(true)} />
      </View>
      {explore ? <Explore channels={channels} /> : <Following channels={channels} explore={() => setExplore(true)} />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  chip: { borderRadius: 24, maxWidth: '100%', paddingHorizontal: 12 },
  channelRow: { flexDirection: 'row', alignItems: 'center' },
  channelLink: { flex: 1, minWidth: 0 },
  stack: { gap: space.md },
  views: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginBottom: space.md },
});
