const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const routes = require('./vercel.json').rewrites.map(({ source }) => new RegExp('^' + source + '/?$'));
const types = {
  'index.html': 'text/html',
  'style.css': 'text/css',
  'main.js': 'text/javascript',
  'ui.js': 'text/javascript',
  'navigation.js': 'text/javascript',
  'engine.js': 'text/javascript',
};
const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  const file = pathname === '/' || routes.some((route) => route.test(pathname)) ? 'index.html' : pathname.slice(1);
  if (!Object.hasOwn(types, file)) {
    res.writeHead(404).end();
    return;
  }
  let data = fs.readFileSync(path.join(__dirname, 'dist', file), 'utf8');
  if (file === 'index.html' && data.includes('name="public-api" content=""'))
    data = data.replace('name="api" content=""', 'name="api" content="http://127.0.0.1:3100"');
  res.writeHead(200, {
    'Content-Type': types[file] + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
  });
  res.end(data);
});
module.exports = server;
if (require.main === module)
  server.listen(8092, '127.0.0.1', () => console.log('JARVIS Admin on http://127.0.0.1:8092'));
