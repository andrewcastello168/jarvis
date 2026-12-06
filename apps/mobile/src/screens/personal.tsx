import { useLocalSearchParams, useRouter } from 'expo-router';
import { Bell, CircleUserRound, ListFilter, LockKeyhole, Settings2, Target } from '../icons';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useJarvis } from '../state';
import { CollectionTimeline, Memories, Projects } from './knowledge';
import { space } from '../theme';
import { Copy, Display, IconButton, Label, PageHeading, Row, Screen, SectionHeading, Segments, Tag } from '../ui';

const views = ['Overview', 'Memory', 'Projects', 'Timeline'] as const;

export function Personal() {
  const router = useRouter();
  const { colors, prefs, account } = useJarvis();
  const { section } = useLocalSearchParams<{ section?: string }>();
  const [current, setCurrent] = useState<(typeof views)[number]>(section === 'Memory' ? 'Memory' : 'Overview');
  useEffect(() => { if (section === 'Memory') setCurrent('Memory'); }, [section]);

  const initial = Array.from(prefs.profile.name.trim())[0]?.toUpperCase() || 'J';
  const interests = account?.interests.filter(item => item.active) ?? [];
  const goals = account?.goals ?? [];

  return <Screen>
    <PageHeading title="Personal" description="See and manage what JARVIS knows about you."
      action={<IconButton icon={Settings2} label="Settings" onPress={() => router.push('/settings')} />} />
    <Segments compact values={views} current={current} onChange={setCurrent} />
    {current === 'Overview' && <>
      <View style={[styles.profile, { borderColor: colors.border }]}>
        <View style={[styles.avatar, { backgroundColor: colors.accentWash }]}><Display size={34} accent>{initial}</Display></View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Label accent>YOUR PROFILE</Label>
          <Display size={36}>{prefs.profile.name}</Display>
          <Copy tone="muted" style={{ fontSize: 12 }}>{account?.profile.occupation || prefs.profile.language}</Copy>
        </View>
      </View>
      {!!account?.profile.description && <Copy tone="muted" style={{ marginTop: 10 }}>{account.profile.description}</Copy>}
      <Row icon={CircleUserRound} title="Edit profile" onPress={() => router.push('/profile-edit')} />
      <View style={styles.section}>
        <SectionHeading title="Interests" action="Manage" onPress={() => router.push('/interests')} />
        {interests.length ? <View style={styles.tags}>{interests.map(item => <Tag key={item.id}>{item.topic}</Tag>)}</View> :
          <Copy tone="muted">Add interests in your profile when you’re ready.</Copy>}
      </View>
      <View style={styles.section}>
        <SectionHeading title="Goals" action="Manage" onPress={() => router.push('/goals')} />
        {goals.length ? goals.map(goal => <Row key={goal.id} icon={Target} title={goal.title} subtitle={goal.status} />) :
          <Copy tone="muted">Add a goal in your profile when you’re ready.</Copy>}
      </View>
      <View style={styles.section}>
        <SectionHeading title="What JARVIS uses" />
        <Row icon={ListFilter} title="Watchlist" subtitle="Manage topics and publishers you follow."
          onPress={() => router.push({ pathname: '/radar', params: { view: 'Watchlist' } })} />
        <Row icon={LockKeyhole} title="Personalization and privacy" subtitle="Control context, memory and public discovery."
          onPress={() => router.push({ pathname: '/preference/[id]', params: { id: 'privacy' } })} />
        <Row icon={Bell} title="Notifications" subtitle="Manage briefings, important alerts and delivery."
          onPress={() => router.push({ pathname: '/preference/[id]', params: { id: 'notifications' } })} />
      </View>
    </>}
    {current === 'Memory' && <Memories />}
    {current === 'Projects' && <Projects />}
    {current === 'Timeline' && <CollectionTimeline />}

  </Screen>;
}

const styles = StyleSheet.create({
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  avatar: { width: 62, height: 62, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  section: { marginTop: space.xl },
  tags: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
});
