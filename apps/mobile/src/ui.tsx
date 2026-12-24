import * as Haptics from 'expo-haptics';
import { useIsFocused, useRouter } from 'expo-router';
import { ArrowLeft, ArrowUpRight, ChevronRight, CircleAlert, type LucideIcon, WifiOff } from './icons';
import { type ComponentRef, type PropsWithChildren, type ReactNode, useCallback, useRef, useState } from 'react';
import {
  Modal,
  ActivityIndicator,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  type TextInputProps,
  type TextProps,
  View,
  type ViewStyle,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useJarvis } from './state';
import { font, metrics, space, scrim } from './theme';

export function useTactile() {
  const { prefs } = useJarvis();
  return () => {
    if (prefs.haptics && Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => {});
  };
}

export function Copy({
  tone = 'ink',
  weight = 'regular',
  style,
  ...props
}: TextProps & {
  tone?: 'ink' | 'muted' | 'faint' | 'accent' | 'danger';
  weight?: 'regular' | 'medium' | 'semibold' | 'bold';
}) {
  const { colors } = useJarvis();
  return (
    <Text {...props} style={[{ color: colors[tone], fontFamily: font[weight], fontSize: 14, lineHeight: 21 }, style]} />
  );
}

export function Label({ children, accent = false }: PropsWithChildren<{ accent?: boolean }>) {
  return (
    <Copy tone={accent ? 'accent' : 'muted'} weight="bold" style={styles.label}>
      {children}
    </Copy>
  );
}

export function Display({
  children,
  size = 46,
  italic = false,
  accent = false,
  style,
}: PropsWithChildren<{
  size?: number;
  italic?: boolean;
  accent?: boolean;
  style?: TextProps['style'];
}>) {
  const { colors } = useJarvis();
  const headingSize = Math.min(34, Math.round(size * 0.7));
  return (
    <Text
      accessibilityRole="header"
      style={[
        {
          fontFamily: italic ? font.italic : font.display,
          color: accent ? colors.accent : colors.ink,
          fontSize: headingSize,
          lineHeight: Math.ceil(headingSize * 1.26),
          letterSpacing: -0.6,
          includeFontPadding: false,
        },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

export function Rule() {
  const { colors } = useJarvis();
  return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.border }} />;
}

export function Button({
  label,
  accessibilityLabel,
  expanded,
  selected,
  onPress,
  icon: Icon,
  kind = 'primary',
  disabled = false,
  style,
}: {
  label: string;
  accessibilityLabel?: string;
  expanded?: boolean;
  selected?: boolean;
  onPress: () => void;
  icon?: LucideIcon;
  kind?: 'primary' | 'outline' | 'quiet' | 'danger';
  disabled?: boolean;
  style?: ViewStyle;
}) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState(false);
  const primary = kind === 'primary';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, selected, expanded }}
      disabled={disabled}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={() => {
        tactile();
        onPress();
      }}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: primary
            ? colors.accent
            : pressed
              ? colors.raised
              : kind === 'outline'
                ? colors.surface
                : 'transparent',
          borderColor: focused ? (primary ? colors.ink : colors.accent) : 'transparent',
          opacity: disabled ? 0.53 : pressed && primary ? 0.82 : 1,
        },
        style,
      ]}
    >
      <Text
        style={{
          color: primary ? colors.onAccent : kind === 'danger' ? colors.danger : colors.ink,
          fontFamily: font.bold,
          fontSize: 14,
          flexShrink: 1,
        }}
      >
        {label}
      </Text>
      {Icon && <Icon size={17} strokeWidth={1.8} color={primary ? colors.onAccent : colors.accent} />}
    </Pressable>
  );
}

export function IconButton({
  icon: Icon,
  label,
  onPress,
  selected,
  filled = false,
  disabled = false,
  plain = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  selected?: boolean;
  filled?: boolean;
  disabled?: boolean;
  plain?: boolean;
}) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      aria-pressed={Platform.OS === 'web' ? selected : undefined}
      accessibilityState={{ selected: Platform.OS === 'web' ? undefined : selected, disabled }}
      disabled={disabled}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={() => {
        tactile();
        onPress();
      }}
      style={({ pressed }) => [
        styles.icon,
        {
          borderColor: focused ? colors.accent : plain ? 'transparent' : colors.border,
          backgroundColor: filled
            ? colors.accent
            : pressed || (selected && !plain)
              ? colors.accentWash
              : plain
                ? 'transparent'
                : colors.surface,
          opacity: disabled ? 0.5 : pressed && filled ? 0.8 : 1,
        },
      ]}
    >
      <Icon
        size={19}
        fill={plain && selected ? colors.accent : 'none'}
        strokeWidth={1.75}
        color={filled ? colors.onAccent : selected ? colors.accent : colors.ink}
      />
    </Pressable>
  );
}

export function BackButton({
  fallback = '/home',
}: {
  fallback?:
    | '/home'
    | '/onboarding'
    | '/welcome'
    | '/radar'
    | '/plugins'
    | '/settings'
    | '/assistant'
    | '/briefing'
    | '/notifications'
    | '/personal';
}) {
  const router = useRouter();
  return (
    <IconButton
      icon={ArrowLeft}
      label="Go back"
      onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback))}
    />
  );
}

export function Screen({
  children,
  header,
  footer,
  full = false,
  followContent = false,
  background,
  onRefresh,
  refreshing = false,
}: PropsWithChildren<{
  header?: ReactNode;
  footer?: ReactNode;
  full?: boolean;
  followContent?: boolean;
  background?: string;
  onRefresh?: () => void;
  refreshing?: boolean;
}>) {
  const { colors, online, reducedMotion } = useJarvis();
  const scrollView = useRef<ComponentRef<typeof ScrollView>>(null);
  const focused = useIsFocused();
  const setScreenRef = useCallback(
    (node: ComponentRef<typeof SafeAreaView> | null) => {
      if (Platform.OS === 'web' && node instanceof HTMLElement) node.inert = !focused;
    },
    [focused],
  );
  const content = (
    <>
      {!online && <Notice icon={WifiOff} text="You’re offline. Reconnect to load updates and save changes." />}
      {children}
    </>
  );
  return (
    <SafeAreaView
      ref={setScreenRef}
      aria-hidden={Platform.OS === 'web' ? !focused : undefined}
      accessibilityElementsHidden={!focused}
      importantForAccessibility={focused ? 'auto' : 'no-hide-descendants'}
      edges={full ? ['top', 'left', 'right', 'bottom'] : ['top', 'left', 'right']}
      style={[styles.screen, { backgroundColor: background ?? colors.background }]}
    >
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {header && <View style={[styles.content, { paddingTop: space.sm, paddingBottom: 0 }]}>{header}</View>}
        <ScrollView
          ref={scrollView}
          refreshControl={
            onRefresh ? (
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={colors.accent}
                colors={[colors.accent]}
              />
            ) : undefined
          }
          onContentSizeChange={
            followContent ? () => scrollView.current?.scrollToEnd({ animated: !reducedMotion }) : undefined
          }
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={styles.scrollContent}
          style={styles.screen}
        >
          <View style={styles.content}>{content}</View>
        </ScrollView>
        {footer && (
          <View style={[styles.footer, { borderColor: colors.border, backgroundColor: colors.background }]}>
            {footer}
          </View>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export function PageHeading({
  title,
  description,
  action,
  back,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  back?: ReactNode;
}) {
  return (
    <View style={styles.pageHeading}>
      {back && <View style={styles.back}>{back}</View>}
      <View style={styles.inline}>
        <View style={styles.flex}>
          <Display>{title}</Display>
        </View>
        {action}
      </View>
      {description && (
        <Copy tone="muted" style={{ marginTop: space.sm }}>
          {description}
        </Copy>
      )}
    </View>
  );
}

export function SectionHeading({ title, action, onPress }: { title: string; action?: string; onPress?: () => void }) {
  return (
    <View style={[styles.inline, { marginBottom: space.sm }]}>
      <Display size={30} style={styles.flex}>
        {title}
      </Display>
      {action && onPress && <Button kind="quiet" label={action} onPress={onPress} icon={ArrowUpRight} />}
    </View>
  );
}

export function Notice({
  icon: Icon = CircleAlert,
  text,
  danger = false,
}: {
  icon?: LucideIcon;
  text: string;
  danger?: boolean;
}) {
  const { colors } = useJarvis();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.notice, { backgroundColor: colors.surface, borderColor: colors.border }]}
    >
      <Icon size={17} color={danger ? colors.danger : colors.accent} strokeWidth={1.75} />
      <Copy tone={danger ? 'danger' : 'muted'} style={{ flex: 1, fontSize: 13, lineHeight: 19 }}>
        {text}
      </Copy>
    </View>
  );
}

export function Tag({ children }: PropsWithChildren) {
  const { colors } = useJarvis();
  return (
    <View style={[styles.tag, { backgroundColor: colors.accentWash }]}>
      <Copy tone="accent" weight="bold" style={{ fontSize: 11, lineHeight: 15 }}>
        {children}
      </Copy>
    </View>
  );
}

export function Option({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      accessibilityRole="button"
      aria-pressed={Platform.OS === 'web' ? selected : undefined}
      accessibilityState={{ selected: Platform.OS === 'web' ? undefined : selected }}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={() => {
        tactile();
        onPress();
      }}
      style={({ pressed }) => [
        styles.option,
        {
          backgroundColor: selected || pressed ? colors.accentWash : colors.surface,
          borderColor: selected || focused ? colors.accent : colors.border,
        },
      ]}
    >
      <Copy tone={selected ? 'accent' : 'ink'} weight="semibold">
        {label}
      </Copy>
    </Pressable>
  );
}

export function Segments<T extends string>({
  values,
  current,
  onChange,
  compact,
  flush,
}: {
  values: readonly T[];
  current: T;
  onChange: (value: T) => void;
  compact?: boolean;
  flush?: boolean;
}) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState<T | null>(null);
  const { width, fontScale } = useWindowDimensions();
  const tight = compact && values.length > 4;
  const wrap = tight && values.length === 6 && width < 44 + 340 * fontScale;
  return (
    <View
      accessibilityRole="tablist"
      style={[styles.segments, flush && { marginBottom: 0 }, tight && { gap: 0 }, { borderBottomColor: colors.border }]}
    >
      {values.map((value) => (
        <Pressable
          key={value}
          accessibilityRole="tab"
          aria-selected={Platform.OS === 'web' ? value === current : undefined}
          accessibilityState={{ selected: Platform.OS === 'web' ? undefined : value === current }}
          onFocus={() => setFocused(value)}
          onBlur={() => setFocused(null)}
          onPress={() => {
            tactile();
            onChange(value);
          }}
          style={({ pressed }) => [
            styles.segment,
            compact && { flexGrow: 1, paddingHorizontal: 3 },
            tight && { flexGrow: 1 },
            wrap && { flexBasis: fontScale > 1.35 ? '50%' : '33.33%' },
            {
              borderBottomColor: value === current ? colors.accent : 'transparent',
              backgroundColor: pressed || focused === value ? colors.surface : 'transparent',
            },
          ]}
        >
          <Copy tone={value === current ? 'accent' : 'muted'} weight="bold" style={{ fontSize: 12 }}>
            {value}
          </Copy>
        </Pressable>
      ))}
    </View>
  );
}

export function Row({
  title,
  subtitle,
  icon: Icon,
  trailing,
  onPress,
}: {
  title: string;
  subtitle?: string;
  icon?: LucideIcon;
  trailing?: ReactNode;
  onPress?: () => void;
}) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  const [focused, setFocused] = useState(false);
  const content = (
    <>
      {Icon && (
        <View style={[styles.rowIcon, { backgroundColor: colors.surface }]}>
          <Icon size={18} color={colors.accent} strokeWidth={1.75} />
        </View>
      )}
      <View style={styles.flex}>
        <Copy weight="bold">{title}</Copy>
        {!!subtitle && (
          <Copy tone="muted" style={{ fontSize: 12, lineHeight: 18, marginTop: 2 }}>
            {subtitle}
          </Copy>
        )}
      </View>
      {trailing ?? (onPress && <ChevronRight color={colors.faint} size={17} />)}
    </>
  );
  if (!onPress) return <View style={[styles.row, { borderColor: colors.border }]}>{content}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onPress={() => {
        tactile();
        onPress();
      }}
      style={({ pressed }) => [
        styles.row,
        {
          borderColor: focused ? colors.accent : colors.border,
          backgroundColor: pressed || focused ? colors.surface : 'transparent',
        },
      ]}
    >
      {content}
    </Pressable>
  );
}

export function Field({
  label,
  error,
  after,
  inputRef,
  style,
  ...input
}: TextInputProps & {
  label: string;
  error?: string;
  after?: ReactNode;
  inputRef?: React.Ref<ComponentRef<typeof TextInput>>;
}) {
  const { colors } = useJarvis();
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      {!!label && (
        <Copy tone="muted" weight="bold" style={{ fontSize: 13 }}>
          {label}
        </Copy>
      )}
      <View
        style={[
          styles.fieldBox,
          {
            backgroundColor: colors.surface,
            borderColor: error
              ? colors.danger
              : focused
                ? colors.accent
                : input.secureTextEntry
                  ? colors.border
                  : 'transparent',
          },
        ]}
      >
        <TextInput
          {...input}
          ref={inputRef}
          accessibilityLabel={input.accessibilityLabel ?? label}
          aria-invalid={!!error}
          placeholderTextColor={colors.faint}
          onFocus={(event) => {
            setFocused(true);
            input.onFocus?.(event);
          }}
          onBlur={(event) => {
            setFocused(false);
            input.onBlur?.(event);
          }}
          style={[styles.input, { color: colors.ink }, style]}
        />
        {after}
      </View>
      {!!error && (
        <Copy accessibilityRole="alert" tone="danger" style={{ fontSize: 12 }}>
          {error}
        </Copy>
      )}
    </View>
  );
}

export function StateView({
  icon: Icon,
  title,
  description,
  action,
  onPress,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  action?: string;
  onPress?: () => void;
}) {
  const { colors } = useJarvis();
  return (
    <View style={[styles.state, { marginTop: space.section }]}>
      <View style={[styles.rowIcon, { backgroundColor: colors.accentWash }]}>
        <Icon size={21} color={colors.accent} strokeWidth={1.7} />
      </View>
      <Display size={32} style={{ textAlign: 'center' }}>
        {title}
      </Display>
      <Copy tone="muted" style={{ textAlign: 'center' }}>
        {description}
      </Copy>
      {action && onPress && <Button kind="outline" label={action} onPress={onPress} />}
    </View>
  );
}

export function LoadingView() {
  const { colors, reducedMotion } = useJarvis();
  return (
    <View
      accessibilityLabel="Loading JARVIS"
      accessibilityRole="progressbar"
      style={{ gap: space.lg, paddingTop: space.xl }}
    >
      {!reducedMotion && <ActivityIndicator color={colors.accent} />}
      <View style={[styles.skeleton, { width: '55%', height: 34, backgroundColor: colors.raised }]} />
      <View style={[styles.skeleton, { height: 170, backgroundColor: colors.surface }]} />
      <View style={[styles.skeleton, { height: 54, backgroundColor: colors.raised }]} />
    </View>
  );
}

export function ExternalButton({ label, url }: { label: string; url: string }) {
  const [error, setError] = useState(false);
  return (
    <View style={{ gap: space.sm }}>
      <Button
        kind="outline"
        label={label}
        icon={ArrowUpRight}
        onPress={() => {
          setError(false);
          void Linking.openURL(url).catch(() => setError(true));
        }}
      />
      {error && <Notice text="Couldn’t open that site. Try again when you’re online." danger />}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  scrollContent: { flexGrow: 1 },
  content: {
    width: '100%',
    maxWidth: metrics.maxWidth,
    alignSelf: 'center',
    paddingHorizontal: metrics.screenPadding,
    paddingTop: 14,
    paddingBottom: 30,
  },
  footer: {
    width: '100%',
    maxWidth: metrics.maxWidth,
    alignSelf: 'center',
    paddingHorizontal: metrics.screenPadding,
    paddingVertical: 12,
  },
  button: {
    minHeight: 48,
    borderRadius: 13,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 9,
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {
    width: metrics.target,
    height: metrics.target,
    borderRadius: 14,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  label: { fontSize: 10, lineHeight: 15, letterSpacing: 1.8 },
  pageHeading: { marginBottom: space.lg, paddingTop: 7 },
  back: { alignSelf: 'flex-start', marginBottom: space.lg },
  inline: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  flex: { flex: 1, minWidth: 0 },
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderWidth: 1,
    borderRadius: 12,
    padding: space.md,
    marginBottom: space.sm,
  },
  tag: {
    minHeight: 25,
    borderRadius: 7,
    paddingHorizontal: 8,
    paddingVertical: 4,
    alignSelf: 'flex-start',
    justifyContent: 'center',
  },
  option: {
    borderWidth: 1,
    borderRadius: 12,
    minHeight: metrics.target,
    justifyContent: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  segments: { flexDirection: 'row', flexWrap: 'wrap', gap: 3, borderBottomWidth: 1, marginBottom: space.lg },
  segment: {
    minHeight: metrics.target,
    minWidth: metrics.target,
    borderBottomWidth: 2,
    paddingHorizontal: 9,
    paddingVertical: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  row: {
    minHeight: 62,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 10,
  },
  rowIcon: { width: 39, height: 39, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  field: { gap: 6 },
  fieldBox: {
    minHeight: 50,
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingRight: 4,
  },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: metrics.target,
    fontFamily: font.medium,
    fontSize: 16,
    paddingHorizontal: 13,
    paddingVertical: 9,
  },
  state: { alignItems: 'center', gap: space.md, padding: space.lg, marginVertical: space.sm },
  skeleton: { borderRadius: 14 },
});

export function Sheet({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const { colors, reducedMotion } = useJarvis();
  return (
    <Modal visible transparent animationType={reducedMotion ? 'none' : 'slide'} onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: scrim }}
      >
        <Pressable accessible={false} onPress={close} style={StyleSheet.absoluteFill} />
        <SafeAreaView
          edges={['left', 'bottom', 'right']}
          style={{
            backgroundColor: colors.surface,
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
            maxHeight: '92%',
            width: '100%',
            maxWidth: metrics.maxWidth,
            alignSelf: 'center',
          }}
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 22, gap: 14 }}
          >
            <View
              style={{
                alignSelf: 'center',
                width: 48,
                height: 4,
                borderRadius: 3,
                backgroundColor: colors.border,
                marginTop: 10,
              }}
            />
            <Copy
              accessibilityRole="header"
              weight="bold"
              style={{ fontSize: 19, lineHeight: 28, textAlign: 'center' }}
            >
              {title}
            </Copy>
            {children}
            <Button label="Cancel" kind="quiet" onPress={close} />
          </ScrollView>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
export function Group({ title, children }: PropsWithChildren<{ title?: string }>) {
  const { colors } = useJarvis();
  return (
    <View style={{ gap: 8 }}>
      {title && (
        <Copy tone="muted" weight="bold" style={{ fontSize: 13 }}>
          {title}
        </Copy>
      )}
      <View style={{ backgroundColor: colors.surface, borderRadius: 18, paddingHorizontal: 15, overflow: 'hidden' }}>
        {children}
      </View>
    </View>
  );
}
export function ListLink({
  title,
  icon: Icon,
  value,
  onPress,
  last = false,
}: {
  title: string;
  icon: LucideIcon;
  value?: string;
  onPress: () => void;
  last?: boolean;
}) {
  const { colors } = useJarvis();
  const tactile = useTactile();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityValue={{ text: value }}
      onPress={() => {
        tactile();
        onPress();
      }}
      style={({ pressed }) => ({
        minHeight: 58,
        paddingVertical: 12,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        opacity: pressed ? 0.6 : 1,
        borderColor: colors.border,
        borderBottomWidth: last ? 0 : StyleSheet.hairlineWidth,
      })}
    >
      <Icon size={18} color={colors.muted} strokeWidth={1.6} />
      <Copy weight="medium" style={{ flex: 1 }}>
        {title}
      </Copy>
      {!!value && (
        <Copy style={{ maxWidth: '38%', fontSize: 12, textAlign: 'right' }} tone="muted">
          {value}
        </Copy>
      )}
      <ChevronRight size={14} color={colors.faint} />
    </Pressable>
  );
}
