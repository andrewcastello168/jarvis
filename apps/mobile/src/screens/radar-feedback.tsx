import { useCallback, useEffect, useRef } from 'react';
import { View } from 'react-native';
import { Bookmark, ThumbsDown, ThumbsUp } from '../icons';
import { useAction, useJarvis } from '../state';
import { space } from '../theme';
import { Button, Copy, IconButton, Notice } from '../ui';
import { useAiResource } from './ai';

type Feedback = { vote: 'like' | 'dislike' | null; bookmarked: boolean; dismissed: boolean };

export function ArticleFeedback({ id }: { id: string }) {
  const { client, online } = useJarvis();
  const action = useAction();
  const path = `/radar/feedback/${id}`;
  const feedback = useAiResource(useCallback(() => client.request<Feedback>(path), [client, path]));
  const recorded = useRef('');
  useEffect(() => {
    if (recorded.current === id || !online) return;
    recorded.current = id;
    void client.request(`/radar/seen/${id}`, { method: 'PATCH' }).catch(() => { recorded.current = ''; });
  }, [client, id, online]);

  const change = (body: Partial<Feedback>) => action.run(async () => {
    await client.request(path, { method: 'PATCH', body });
    feedback.retry();
  });
  const row = feedback.data;
  const disabled = !online || action.busy;
  return <View style={{ gap: space.sm }}>
    {feedback.error && <><Notice danger text={feedback.error} /><Button label="Retry feedback" kind="quiet" onPress={feedback.retry} /></>}
    {!!action.error && <Notice danger text={action.error} />}
    {row && <>
      <Copy weight="bold">Shape your recommendations</Copy>
      <View style={{ gap: space.sm, flexDirection: 'row', flexWrap: 'wrap' }}>
        <IconButton icon={ThumbsUp} label={row.vote === 'like' ? 'Undo like' : 'Like article'} selected={row.vote === 'like'} disabled={disabled}
          onPress={() => change({ vote: row.vote === 'like' ? null : 'like' })} />
        <IconButton icon={ThumbsDown} label={row.vote === 'dislike' ? 'Undo dislike' : 'Dislike article'} selected={row.vote === 'dislike'} disabled={disabled}
          onPress={() => change({ vote: row.vote === 'dislike' ? null : 'dislike' })} />
        <IconButton icon={Bookmark} label={row.bookmarked ? 'Remove bookmark' : 'Bookmark article'} selected={row.bookmarked} disabled={disabled}
          onPress={() => change({ bookmarked: !row.bookmarked })} />
        <Button label={row.dismissed ? 'Undo dismissal' : 'Dismiss from For You'} kind="quiet" disabled={disabled}
          onPress={() => change({ dismissed: !row.dismissed })} />
      </View>
    </>}
  </View>;
}
