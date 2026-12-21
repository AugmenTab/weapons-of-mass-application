/**
 * The personal server announces Record mode in the served shell. Display only: every capability
 * is decided and enforced by the server.
 */
export function isRecordMode(doc: Document = document): boolean {
  return doc.querySelector('meta[name="wma-mode"]')?.getAttribute('content') === 'record';
}
