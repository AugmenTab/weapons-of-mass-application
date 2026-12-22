import { reports } from '@wma/db';
import type { ExportRequest } from '@wma/shared';
import { renderCsv, renderJson, renderZip } from './files';
import { renderPdf } from './pdf';
import { exportFileName } from './project';

export class RenderError extends Error {
  readonly code = 'render_failed' as const;
  constructor(message = 'The report could not be rendered; nothing was saved.') {
    super(message);
    this.name = 'RenderError';
  }
}

const RENDER_BUDGET_MS = 30_000;

async function withBudget<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new RenderError('Rendering took too long; nothing was saved.')),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Renders the requested formats from the frozen snapshot (the same population in every format),
 * optionally bundled with verified evidence, then stores them. Repeating the request key returns
 * the first result without rendering again.
 */
export async function exportReport(
  handle: Parameters<typeof reports.prepareExport>[0],
  userId: string,
  snapshotId: string,
  request: ExportRequest,
  deps: reports.ReportDeps,
  budgetMs = RENDER_BUDGET_MS,
): Promise<reports.ExportResult> {
  const { snapshot, evidence, prior } = await reports.prepareExport(
    handle,
    userId,
    snapshotId,
    request,
    deps,
  );
  if (prior) return prior;
  const d = snapshot.data;
  const name = (ext: string) =>
    exportFileName(snapshot.type, d.range.start, d.range.end, snapshot.revision, ext);
  const rendered = await withBudget(
    (async () => {
      const out: Array<{ format: 'pdf' | 'csv' | 'json'; name: string; bytes: Uint8Array }> = [];
      for (const f of request.formats) {
        if (f === 'pdf')
          out.push({
            format: 'pdf',
            name: name('pdf'),
            bytes: (await renderPdf(d, snapshot.revision)).bytes,
          });
        if (f === 'csv') out.push({ format: 'csv', name: name('csv'), bytes: renderCsv(d) });
        if (f === 'json')
          out.push({ format: 'json', name: name('json'), bytes: renderJson(d, snapshot.revision) });
      }
      return out;
    })(),
    budgetMs,
  ).catch((e) => {
    throw e instanceof RenderError ? e : new RenderError();
  });
  const files: reports.RenderedFile[] = request.zip
    ? [
        {
          format: 'zip',
          fileName: name('zip'),
          bytes: renderZip(
            d,
            snapshot.revision,
            rendered.map((r) => ({ name: `report.${r.format}`, bytes: r.bytes })),
            evidence,
          ),
        },
      ]
    : rendered.map((r) => ({ format: r.format, fileName: r.name, bytes: r.bytes }));
  return reports.saveExport(handle, userId, snapshotId, request, files, deps);
}
