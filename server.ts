import { BRAND } from './shared/brand.ts';
import dotenv from 'dotenv';
dotenv.config();

import path from 'node:path';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { setDefaultResultOrder } from 'node:dns';
import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer as createViteServer } from 'vite';
import { apiRouter } from './server/routes/api.ts';
import { getDb } from './server/database/postgres.ts';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const localHost = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const privateFile = /(?:^|[/\\])(?:\.env[^/\\]*|\.npmrc|\.yarnrc\.yml|\.git|\.vercel|data|uploads|captures|recordings)(?:[/\\]|$)|\.(?:db|sqlite)[^/\\]*$|\.(?:crt|pem|key|p12|pfx|cer|der|log|har)$/i;

async function startServer() {
  // Some Windows networks advertise IPv6 without a working upstream route.
  if (process.platform === 'win32') setDefaultResultOrder('ipv4first');

  // Initialize the PostgreSQL connection and create required tables on startup.
  await getDb();

  const app = express();

  if (isProduction) {
    app.set('trust proxy', 1);
  }

  const server = createServer(app);
  app.disable('x-powered-by');

  // In development, accept only local requests. Render production requests
  // are accepted through the trusted proxy configured above.
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const host = req.headers.host ?? '';

    if (!isProduction && (
      !localHost.test(host) ||
      req.headers.forwarded ||
      req.headers['x-forwarded-for']
    )) {
      res.status(403).json({ error: 'This server accepts local requests only.' });
      return;
    }

    if (isProduction && !host) {
      res.status(403).json({ error: 'Invalid request host.' });
      return;
    }

    // Check before both Vite middleware and the production SPA fallback.
    let pathname: string;
    try {
      pathname = decodeURIComponent(req.path);
    } catch {
      res.status(400).json({ error: 'Invalid request path.' });
      return;
    }

    if (privateFile.test(pathname)) {
      res.status(404).end();
      return;
    }

    next();
  });

  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');

    const origin = req.headers.origin;
    const expectedOrigin = `${req.protocol}://${req.headers.host}`;

    if (
      (origin && origin !== expectedOrigin) ||
      req.headers['sec-fetch-site'] === 'cross-site'
    ) {
      res.status(403).json({ error: 'Invalid API request origin.' });
      return;
    }

    next();
  });

  app.use('/api/tts', express.json({ limit: '8kb' }));
  app.use('/api', express.json({ limit: '15mb' }), apiRouter);

  // Return JSON 404 for unknown API paths rather than falling through to HTML.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (isProduction) {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('*', (_req: Request, res: Response) => {
        res.status(503).send('Production build not found. Run npm run build first.');
      });
    }
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: process.env.DISABLE_HMR === 'true' ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);

    // Body-parser errors can carry the submitted body. Only expose fixed messages.
    const status = (err as { status?: number } | null)?.status;

    if (status === 413) {
      res.status(413).json({
        error: req.path.startsWith('/api/tts')
          ? 'Speech request too large. Please use a shorter message.'
          : 'The request is too large. Please capture or choose a smaller image.',
      });
    } else if (status === 400) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
    } else if (status === 415) {
      res.status(415).json({ error: 'Unsupported request encoding.' });
    } else {
      res.status(500).json({ error: 'An unexpected server error occurred.' });
    }
  });

  server.listen(PORT, '0.0.0.0', () => {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : PORT;
    console.log(`${BRAND.name} running on http://localhost:${port}`);
  });
}

startServer().catch((error) => {
  console.error(`Failed to start ${BRAND.name} server`, error);
  process.exit(1);
});
