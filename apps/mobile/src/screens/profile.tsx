import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { BackgroundFields, TimezonePicker, InterestField, splitInterests } from './profile-fields';
import type { Goal, OccupationStatus } from '../account';
import { languages } from '../data';
import { Target } from '../icons';
import { useAction, useJarvis } from '../state';
import { BackButton, Button, Copy, Field, Notice, Option, PageHeading, Row, Screen, StateView } from '../ui';

export function ProfileEditor() {
  const router = useRouter();
  const { account, saveProfile, colors } = useJarvis();
  const action = useAction();
  const profile = account?.profile;
  const [name, setName] = useState(profile?.displayName ?? '');
  const [status, setStatus] = useState<OccupationStatus>(profile?.occupationStatus ?? 'working');
  const [occupation, setOccupation] = useState(profile?.occupation ?? '');
  const [signals, setSignals] = useState(profile?.otherInterests?.join(', ') ?? '');
  const [expanded, show] = useState(false);
  const [industry, setIndustry] = useState(profile?.industry ?? '');
  const [description, setDescription] = useState(profile?.description ?? '');
  const [zone, setZone] = useState({
    timezone: profile?.timezone ?? 'UTC',
    timezoneAuto: profile?.timezoneAuto ?? true,
  });
  const [language, setLanguage] = useState(profile?.language ?? 'English');
  return (
    <Screen full>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <BackButton fallback="/settings" />
        <Copy weight="bold" style={{ fontSize: 18 }}>
          Profile
        </Copy>
        <View style={{ width: 44 }} />
      </View>
      <View
        style={{
          alignSelf: 'center',
          marginVertical: 36,
          width: 76,
          minHeight: 76,
          justifyContent: 'center',
          alignItems: 'center',
          backgroundColor: colors.accentWash,
          borderRadius: 38,
        }}
      >
        <Copy weight="bold" tone="accent" style={{ fontSize: 22, lineHeight: 32 }}>
          {name
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((p) => p[0])
            .join('')
            .toUpperCase()}
        </Copy>
      </View>
      <View style={styles.form}>
        <Field label="Preferred name" value={name} onChangeText={setName} maxLength={64} />
        <BackgroundFields status={status} setStatus={setStatus} detail={occupation} setDetail={setOccupation} />
        <InterestField value={signals} change={setSignals} />
        <Button
          label={expanded ? 'Fewer details' : 'More details'}
          expanded={expanded}
          kind="quiet"
          onPress={() => show(!expanded)}
        />
        {expanded && (
          <>
            <Field label="Industry or field" value={industry} onChangeText={setIndustry} maxLength={120} />
            <Field label="About you" value={description} onChangeText={setDescription} maxLength={1000} multiline />
            <TimezonePicker zone={zone} change={setZone} />
            <Copy weight="bold">Preferred language</Copy>
            <View style={styles.options}>
              {languages.map((label) => (
                <Option key={label} label={label} selected={language === label} onPress={() => setLanguage(label)} />
              ))}
            </View>
          </>
        )}
        {!!action.error && <Notice danger text={action.error} />}
        <Button
          label={action.busy ? 'Saving…' : 'Save profile'}
          disabled={action.busy || !name.trim()}
          onPress={() =>
            action.run(async () => {
              await saveProfile({
                otherInterests: splitInterests(signals),
                displayName: name,
                occupation: occupation.trim() || null,
                industry: industry.trim() || null,
                description: description.trim() || null,
                language,
                occupationStatus: status,
                ...zone,
              });
              if (router.canGoBack()) router.back();
              else router.replace('/personal');
            })
          }
        />
      </View>
    </Screen>
  );
}

const priorities = [1, 2, 3, 4, 5];
const statuses = ['active', 'paused', 'completed'] as const;
const statusLabels = { active: 'Active', paused: 'Paused', completed: 'Completed' };

function Priority({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <>
      <Copy weight="bold">Priority</Copy>
      <View style={styles.options}>
        {priorities.map((item) => (
          <Option key={item} label={String(item)} selected={item === value} onPress={() => onChange(item)} />
        ))}
      </View>
    </>
  );
}

function ItemActions({
  label,
  busy,
  error,
  invalid,
  onSave,
  onRemove,
  onCancel,
}: {
  label: string;
  busy: boolean;
  error: string;
  invalid: boolean;
  onSave: () => void;
  onRemove?: () => void;
  onCancel: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  return (
    <>
      {!!error && <Notice danger text={error} />}
      <Button label={busy ? 'Please wait…' : `Save ${label}`} disabled={busy || invalid} onPress={onSave} />
      {onRemove && (
        <Button
          label={confirm ? `Confirm remove ${label}` : `Remove ${label}`}
          kind="outline"
          disabled={busy}
          onPress={() => {
            if (confirm) onRemove();
            else setConfirm(true);
          }}
        />
      )}
      <Button label="Cancel" kind="quiet" disabled={busy} onPress={onCancel} />
    </>
  );
}

function GoalForm({ initial, close }: { initial?: Goal; close: () => void }) {
  const { saveGoal, removeGoal } = useJarvis();
  const action = useAction();
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [priority, setPriority] = useState(initial?.priority ?? 3);
  const [status, setStatus] = useState<Goal['status']>(initial?.status ?? 'active');
  const [date, setDate] = useState(initial?.targetDate ?? '');
  return (
    <View style={styles.form}>
      <Field label="Goal title" value={title} onChangeText={setTitle} maxLength={120} />
      <Field label="Description" value={description} onChangeText={setDescription} maxLength={1000} multiline />
      <Field label="Target date" placeholder="YYYY-MM-DD" value={date} onChangeText={setDate} maxLength={10} />
      <Priority value={priority} onChange={setPriority} />
      <Copy weight="bold">Status</Copy>
      <View style={styles.options}>
        {statuses.map((item) => (
          <Option key={item} label={statusLabels[item]} selected={item === status} onPress={() => setStatus(item)} />
        ))}
      </View>
      <ItemActions
        label="goal"
        busy={action.busy}
        error={action.error}
        invalid={!title.trim()}
        onCancel={close}
        onSave={() =>
          action.run(async () => {
            await saveGoal(
              { title, description: description.trim() || null, priority, status, targetDate: date.trim() || null },
              initial?.id,
            );
            close();
          })
        }
        onRemove={
          initial
            ? () =>
                action.run(async () => {
                  await removeGoal(initial.id);
                  close();
                })
            : undefined
        }
      />
    </View>
  );
}

export function GoalsEditor() {
  const { account } = useJarvis();
  const [editing, setEditing] = useState<Goal | 'new' | null>(null);
  return (
    <Screen full>
      <PageHeading title="Goals" description="Keep track of what you want to work toward." back={<BackButton />} />
      {editing ? (
        <GoalForm
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? undefined : editing}
          close={() => setEditing(null)}
        />
      ) : (
        <>
          {account?.goals.map((item) => (
            <Row
              key={item.id}
              icon={Target}
              title={item.title}
              subtitle={`${statusLabels[item.status]} · Priority ${item.priority}${item.targetDate ? ` · ${item.targetDate}` : ''}`}
              onPress={() => setEditing(item)}
            />
          ))}
          {!account?.goals.length && (
            <StateView
              icon={Target}
              title="Choose what matters."
              description="Add a goal you want JARVIS to keep in view."
            />
          )}
          <Button label="Add goal" onPress={() => setEditing('new')} style={styles.add} />
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  form: { gap: 14 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  add: { marginTop: 18 },
});
