import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

/**
 * The personal shell's index.html: remote font links removed (no remote assets) and the server's
 * mode announced so the bundle renders the Record-mode shell. The mode is display only; every
 * capability is enforced on the server.
 */
export function personalIndexHtml(html: string): string {
  return html
    .replace(/\s*<link[^>]*fonts\.(googleapis|gstatic)\.com[^>]*>/g, '')
    .replace(
      /\s*<link\s+rel="stylesheet"\s+href="https:\/\/fonts\.googleapis\.com[^"]*"\s*\/>/g,
      '',
    )
    .replace(
      /<head>(\s*<meta charset="[^"]*"\s*\/?>)?/i,
      (m) => `${m}\n    <meta name="wma-mode" content="record" />`,
    )
    .replace(/<title>[^<]*<\/title>/, '<title>WoMA · Record mode</title>');
}

export interface StaticSite {
  /** A file from the build, the shell for an app route, or null (not found). */
  serve(path: string): { body: Buffer | string; type: string; immutable: boolean } | null;
}

export function staticSite(dist: string): StaticSite | null {
  const root = resolve(dist);
  const indexFile = resolve(root, 'index.html');
  if (!existsSync(indexFile)) return null;
  const index = personalIndexHtml(readFileSync(indexFile, 'utf8'));
  return {
    serve(path) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(path);
      } catch {
        return null;
      }
      if (decoded.includes('\0')) return null;
      const abs = resolve(root, '.' + decoded);
      if (abs !== root && abs.startsWith(root + sep) && abs !== indexFile) {
        try {
          if (statSync(abs).isFile()) {
            const type = TYPES[extname(abs).toLowerCase()] ?? 'application/octet-stream';
            return { body: readFileSync(abs), type, immutable: decoded.startsWith('/assets/') };
          }
        } catch {
          // fall through
        }
      }
      // App routes (no extension) get the shell; a missing asset is a 404.
      if (extname(decoded) === '' || decoded.endsWith('/') || abs === indexFile) {
        return { body: index, type: TYPES['.html']!, immutable: false };
      }
      return null;
    },
  };
}
