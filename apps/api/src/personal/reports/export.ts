import { reports } from '@wma/db';
import type { DownloadFormat, DownloadRequest } from '@wma/shared';
import { renderCsv, renderJson, renderZip } from './files';
import { renderPdf } from './pdf';
import { exportFileName } from './project';

export class RenderError extends Error {
  readonly code = 'render_failed' as const;
  constructor(message = 'The report could not be rendered.') {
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
        timer = setTimeout(() => reject(new RenderError('Rendering took too long.')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Draws one file from the frozen snapshot at the moment it is asked for. The same snapshot always
 * gives the same content, so nothing is stored.
 */
export async function downloadReport(
  handle: Parameters<typeof reports.prepareDownload>[0],
  userId: string,
  snapshotId: string,
  request: DownloadRequest,
  deps: reports.ReportDeps,
  budgetMs = RENDER_BUDGET_MS,
): Promise<{ fileName: string; bytes: Uint8Array }> {
  const { snapshot, evidence } = await reports.prepareDownload(
    handle,
    userId,
    snapshotId,
    request,
    deps,
  );
  const d = snapshot.data;
  const render = async (format: DownloadFormat): Promise<Uint8Array> => {
    if (format === 'pdf') return (await renderPdf(d, snapshot.revision)).bytes;
    if (format === 'csv') return renderCsv(d);
    if (format === 'json') return renderJson(d, snapshot.revision);
    const files = [];
    for (const f of ['pdf', 'csv', 'json'] as const)
      files.push({ name: `report.${f}`, bytes: await render(f) });
    return renderZip(d, snapshot.revision, files, evidence);
  };
  const bytes = await withBudget(render(request.format), budgetMs).catch((e) => {
    throw e instanceof RenderError ? e : new RenderError();
  });
  return {
    fileName: exportFileName(
      snapshot.type,
      d.range.start,
      d.range.end,
      snapshot.revision,
      request.format,
    ),
    bytes,
  };
}
