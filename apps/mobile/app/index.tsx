import { Redirect } from 'expo-router';
import { Welcome } from '../src/screens/entry';
import { useJarvis } from '../src/state';
import { LoadingView, Screen } from '../src/ui';

export default function Entry() {
  const { ready, account, justOnboarded } = useJarvis();
  if (!ready) return <Screen full><LoadingView /></Screen>;
  if (account) return <Redirect href={!account.profile.onboardedAt ? '/onboarding' : justOnboarded ? '/radar' : '/home'} />;
  return <Welcome />;
}
