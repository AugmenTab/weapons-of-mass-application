import { ApiError, errorMessage } from '../../api';

export const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="banner error">
      {text}
    </p>
  ) : null;

/** The server's own words for each problem, or a general message. */
export function explainAll(e: unknown): string[] {
  const issues =
    e instanceof ApiError
      ? (e.details as { issues?: { message: string }[] } | undefined)?.issues
      : undefined;
  return issues?.length ? [...new Set(issues.map((i) => i.message))] : [errorMessage(e)];
}
export const explain = (e: unknown): string => explainAll(e).join(' ');
