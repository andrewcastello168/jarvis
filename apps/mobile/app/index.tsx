import { Redirect } from 'expo-router';
import { Welcome } from '../src/screens/entry';
import { useJarvis } from '../src/state';
import { LoadingView, Screen } from '../src/ui';

export default function Entry() {
  const { ready, prefs } = useJarvis();
  if (!ready) return <Screen full><LoadingView /></Screen>;
  if (prefs.entered) return <Redirect href="/home" />;
  return <Welcome />;
}
