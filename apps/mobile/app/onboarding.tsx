import { Onboarding } from '../src/screens/entry';
import { useJarvis } from '../src/state';
import { LoadingView, Screen } from '../src/ui';

export default function OnboardingRoute() {
  const { ready } = useJarvis();
  return ready ? <Onboarding /> : <Screen full><LoadingView /></Screen>;
}
