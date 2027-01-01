import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/data', express.static(path.join(__dirname, 'data')));
app.use('/js', express.static(path.join(__dirname, 'js')));

app.get('/manifest.webmanifest', (_req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.sendFile(path.join(__dirname, 'manifest.webmanifest'));
});

app.get('/firebase-applet-config.json', (_req, res) => {
  res.sendFile(path.join(__dirname, 'firebase-applet-config.json'));
});

app.use((req, res, next) => {
  if (
    req.path.startsWith('/assets/') ||
    req.path.startsWith('/data/') ||
    req.path.startsWith('/js/') ||
    /\.[^/]+$/.test(req.path)
  ) {
    return res.status(404).end();
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    return res.sendFile(path.join(__dirname, 'index.html'));
  }
  return next();
});

app.listen(PORT, HOST, () => {
  console.log(`CourseMaster server listening on http://${HOST}:${PORT}`);
});
