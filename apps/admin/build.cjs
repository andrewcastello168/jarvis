const { readFileSync, writeFileSync } = require('node:fs');
const origin = process.env.JARVIS_ADMIN_API_ORIGIN || '';
const proxy = process.env.VERCEL === '1';
if (proxy && (!origin.startsWith('https://') ||
    [process.env.VERCEL_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].includes(origin.slice(8)))) {
  throw new Error('Set JARVIS_ADMIN_API_ORIGIN to the HTTPS origin of the separate JARVIS API project.');
}
if (origin) {
  const url = new URL(origin);
  if (url.origin !== origin || !(url.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(url.hostname))) {
    throw new Error('Use an exact HTTPS API origin or a loopback origin for development.');
  }
}
writeFileSync(
  'dist/style.css',
  ['style', 'engine', 'navigation'].map((name) => readFileSync('src/' + name + '.css', 'utf8')).join('\n'),
);
writeFileSync('dist/index.html', readFileSync('src/index.html', 'utf8').replace('__ORIGIN__', proxy ? '' : origin).replace('__PUBLIC_API__', origin));
