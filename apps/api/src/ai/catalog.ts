import { loadRootEnv } from '../config.js';
import { InferHubProvider } from './providers.js';

loadRootEnv();
const provider = new InferHubProvider(process.env.JARVIS_INFERHUB_API_KEY?.trim() || undefined);
provider.discover(AbortSignal.timeout(10000)).then(models => {
  console.log(JSON.stringify(models, null, 2));
}).catch(() => {
  console.error('Could not load the InferHub catalog. Check network access and credentials.');
  process.exitCode = 1;
});
