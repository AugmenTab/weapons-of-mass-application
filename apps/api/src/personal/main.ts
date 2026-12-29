import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { createDb } from '@wma/db';
import {
  appConnection,
  COMPOSE_DB_HOST,
  inCompose,
  personalPaths,
  resolveAbsolute,
  scheduleTurn,
  schemaReady,
} from '@wma/db/ops';
import type { RuntimeConfig } from '@wma/shared';
import { createPersonalApp } from './app';

const WEB_DIST = resolve(import.meta.dirname, '../../../web/dist');

/**
 * Starts the Record-mode server: loopback only (in Compose the container's own network, of which
 * only 127.0.0.1 on the host is published), application role only (owner credentials stay
 * with installation and migration), no provider configuration read or required.
 */
export async function startPersonal(runtime: RuntimeConfig): Promise<void> {
  const env = process.env;
  if (!env.WMA_HOME) throw new Error('api: WMA_HOME must be set in Record mode');
  const paths = personalPaths(resolveAbsolute(env.WMA_HOME));
  const compose = inCompose(env);
  // Outside a container this would listen to the whole network.
  if (compose && !['/.dockerenv', '/run/.containerenv'].some((f) => existsSync(f)))
    throw new Error('api: WMA_DEPLOYMENT=compose is for a container only');
  if (!schemaReady(paths, env)) throw new Error('api: the database is not at this version');
  const url = compose ? appConnection(paths, env)?.url : env.WMA_APP_DATABASE_URL;
  if (!url) throw new Error('api: WMA_APP_DATABASE_URL must be set in Record mode');
  const parsed = new URL(url);
  if (decodeURIComponent(parsed.username) !== 'wma_app') {
    throw new Error('api: Record mode connects as the application role only');
  }
  const hosts = compose ? [COMPOSE_DB_HOST] : ['127.0.0.1', 'localhost', '::1', '[::1]'];
  if (!hosts.includes(parsed.hostname)) {
    throw new Error('api: the personal database must be on loopback');
  }
  const port = Number(env.WMA_API_PORT ?? 4317);
  if (!Number.isInteger(port) || port <= 0 || port > 65535)
    throw new Error('api: bad WMA_API_PORT');

  mkdirSync(paths.filesDir, { recursive: true, mode: 0o700 });
  const db = createDb(url);
  const app = createPersonalApp({
    db,
    runtime,
    origins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`],
    maintenanceFile: paths.maintenanceFile,
    inflightFile: paths.inflightFile,
    webDist: env.WMA_WEB_DIST ?? WEB_DIST,
    filesDir: paths.filesDir,
    automation: compose
      ? () => ({
          stop: existsSync(paths.stopFile),
          discovery: scheduleTurn(paths, 'discovery') !== null,
          search: scheduleTurn(paths, 'search') !== null,
          applications: scheduleTurn(paths, 'applications') !== null,
        })
      : null,
  });
  const hostname = compose ? '0.0.0.0' : '127.0.0.1';
  const server = serve({ fetch: app.fetch, port, hostname }, (info) => {
    console.log(`personal api listening on 127.0.0.1:${info.port} (Record mode)`);
  });
  const stop = () => {
    server.close(() => {
      void db.close().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
