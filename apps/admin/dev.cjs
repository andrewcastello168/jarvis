const http = require('node:http');
const fs = require('node:fs');
const types = {
  'index.html': 'text/html',
  'style.css': 'text/css',
  'main.js': 'text/javascript',
  'ui.js': 'text/javascript',
  'engine.js': 'text/javascript',
};
http
  .createServer((req, res) => {
    const file = req.url === '/' ? 'index.html' : req.url.slice(1);
    if (!Object.hasOwn(types, file)) {
      res.writeHead(404).end();
      return;
    }
    let data = fs.readFileSync('dist/' + file, 'utf8');
    if (file === 'index.html')
      data = data.replace('name="api" content=""', 'name="api" content="http://127.0.0.1:3100"');
    res.writeHead(200, {
      'Content-Type': types[file] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Frame-Options': 'DENY',
    });
    res.end(data);
  })
  .listen(8092, '127.0.0.1', () => console.log('JARVIS Admin on http://127.0.0.1:8092'));
