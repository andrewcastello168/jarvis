import { useLocalSearchParams } from 'expo-router';
import { ChannelScreen } from '../../src/screens/channels';

export default function ChannelRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ChannelScreen id={typeof id === 'string' ? id : ''} />;
}
