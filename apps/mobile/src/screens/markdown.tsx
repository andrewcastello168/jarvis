import * as Clipboard from 'expo-clipboard';
import { marked, type Token, type Tokens } from 'marked';
import { Fragment, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useJarvis } from '../state';
import { font } from '../theme';
import { Button, Copy, Display, Label } from '../ui';

function inline(tokens: Token[]): React.ReactNode {
  return tokens.map((token, index) => {
    switch (token.type) {
      case 'strong': return <Text key={index} style={{ fontFamily: font.bold }}>{inline((token as Tokens.Strong).tokens)}</Text>;
      case 'em': return <Text key={index} style={{ fontStyle: 'italic' }}>{inline((token as Tokens.Em).tokens)}</Text>;
      case 'codespan': return <Text key={index} style={{ fontFamily: 'monospace' }}>{(token as Tokens.Codespan).text}</Text>;
      case 'link': return <Fragment key={index}>{inline((token as Tokens.Link).tokens)}</Fragment>;
      case 'image': return <Fragment key={index}>{(token as Tokens.Image).text}</Fragment>;
      case 'br': return '\n';
      case 'text': {
        const value = token as Tokens.Text;
        return <Fragment key={index}>{value.tokens ? inline(value.tokens) : value.text}</Fragment>;
      }
      default: return <Fragment key={index}>{token.raw}</Fragment>;
    }
  });
}

function CodeBlock({ token }: { token: Tokens.Code }) {
  const { colors } = useJarvis();
  const [copyState, setCopyState] = useState('Copy code');
  return <View style={[styles.code, { backgroundColor: colors.surface, borderColor: colors.border }]}>
    <View style={styles.codeHeader}>
      <Label>{token.lang || 'CODE'}</Label>
      <Button kind="quiet" label={copyState} onPress={() => {
        void Clipboard.setStringAsync(token.text).then(copied => setCopyState(copied ? 'Copied' : 'Copy unavailable'))
          .catch(() => setCopyState('Copy unavailable'));
      }} />
    </View>
    <ScrollView horizontal style={{ maxWidth: '100%' }} contentContainerStyle={{ padding: 11 }}>
      <Copy selectable style={{ fontFamily: 'monospace', fontSize: 13 }}>{token.text}</Copy>
    </ScrollView>
  </View>;
}

function Blocks({ tokens }: { tokens: Token[] }) {
  const { colors } = useJarvis();
  return <View style={styles.stack}>
    {tokens.map((token, key) => {
      if (token.type === 'space') return null;
      if (token.type === 'code') return <CodeBlock key={key} token={token as Tokens.Code} />;
      if (token.type === 'heading') {
        const heading = token as Tokens.Heading;
        return <Display key={key} size={heading.depth < 3 ? 31 : 25}>{inline(heading.tokens)}</Display>;
      }
      if (token.type === 'paragraph' || token.type === 'text') {
        const paragraph = token as Tokens.Paragraph | Tokens.Text;
        return <Copy key={key} selectable>{paragraph.tokens ? inline(paragraph.tokens) : paragraph.text}</Copy>;
      }
      if (token.type === 'blockquote') return <View key={key} style={[styles.quote, { borderColor: colors.accent }]}>
        <Blocks tokens={(token as Tokens.Blockquote).tokens} />
      </View>;
      if (token.type === 'list') {
        const list = token as Tokens.List;
        const start = typeof list.start === 'number' ? list.start : 1;
        return <View key={key} style={styles.stack}>
          {list.items.map((item, index) => <View style={styles.list} key={index}>
            <Copy tone="accent">{list.ordered ? `${start + index}.` : '•'}</Copy>
            <View style={{ flex: 1, minWidth: 0 }}><Blocks tokens={item.tokens} /></View>
          </View>)}
        </View>;
      }
      // HTML, remote images and unsupported formats are rendered only as text.
      return <Copy key={key} selectable>{token.raw}</Copy>;
    })}
  </View>;
}

export function MarkdownResponse({ text }: { text: string }) {
  const tokens = useMemo(() => {
    try { return marked.lexer(text); }
    catch { return null; }
  }, [text]);
  return tokens ? <Blocks tokens={tokens} /> : <Copy selectable>{text}</Copy>;
}

const styles = StyleSheet.create({
  stack: { gap: 9 },
  list: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  quote: { borderLeftWidth: 2, paddingLeft: 11 },
  code: { width: '100%', overflow: 'hidden', borderWidth: 1, borderRadius: 13 },
  codeHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 11 },
});
