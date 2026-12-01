import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const htmlContent = fs.readFileSync(path.join(__dirname, 'static', 'index.html'), 'utf-8');

const tasks = [
  { id: 1, title: 'Configure Native Lambda Web Function', done: true },
  { id: 2, title: 'Test multi-concurrent HTTP server', done: false }
];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // 1. Serve the static frontend
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(htmlContent);
    return;
  }

  // 2. GET /api/tasks
  if (req.method === 'GET' && url.pathname === '/api/tasks') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ tasks }));
    return;
  }

  // 3. POST /api/tasks
  if (req.method === 'POST' && url.pathname === '/api/tasks') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const { title } = JSON.parse(body || '{}');
      const newTask = { id: tasks.length + 1, title, done: false };
      tasks.push(newTask);
      res.writeHead(201, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(newTask));
    });
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not Found' }));
});

// Lambda Web Functions pass the bind address via AWS_LAMBDA_HTTP_ENDPOINT
const endpoint = process.env.AWS_LAMBDA_HTTP_ENDPOINT || '0.0.0.0:3000';
const [host, port] = endpoint.split(':');

server.listen(Number(port), host, () => {
  console.log(`Web Function listening on http://${host}:${port}`);
});

// Graceful shutdown on SIGTERM
process.on('SIGTERM', () => server.close(() => process.exit(0)));

