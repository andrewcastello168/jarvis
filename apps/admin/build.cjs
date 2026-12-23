const { readFileSync, writeFileSync } = require('node:fs');
const origin = process.env.JARVIS_ADMIN_API_ORIGIN || '';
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
writeFileSync('dist/index.html', readFileSync('src/index.html', 'utf8').replace('__ORIGIN__', origin));
