import { z } from 'zod';

type Json = Record<string, unknown>;

/** Never sent. What they say is checked here, on the whole reply. */
const DROPPED = new Set(['$schema', 'default']);
/**
 * Limits that go along as words and not as rules. The strict format is documented to know some of
 * them for some models only, and one that it does not know fails the whole call. Whoever asks has
 * to expect that they are broken.
 */
const IN_WORDS: Record<string, (v: unknown) => string> = {
  minLength: (v) => `at least ${String(v)} characters`,
  maxLength: (v) => `at most ${String(v)} characters`,
  pattern: (v) => `matches ${String(v)}`,
  format: (v) => `format ${String(v)}`,
  multipleOf: (v) => `a multiple of ${String(v)}`,
};
/** What stands for "any whole number" in JSON Schema is no limit that anybody meant. */
const HUGE = new Set<unknown>([Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER]);

const isObj = (v: unknown): v is Json => v !== null && typeof v === 'object' && !Array.isArray(v);

/** For `{anyOf: [X, {type: 'null'}]}` returns X; otherwise null. */
function nonNullVariant(node: unknown): Json | null {
  if (isObj(node) && Array.isArray(node.type)) {
    const rest = (node.type as unknown[]).filter((t) => t !== 'null');
    return rest.length === 1 && node.type.length === 2 ? { ...node, type: rest[0] } : null;
  }
  if (!isObj(node) || !Array.isArray(node.anyOf) || node.anyOf.length !== 2) return null;
  const [a, b] = node.anyOf as unknown[];
  const isNull = (x: unknown) => isObj(x) && x.type === 'null';
  if (isNull(b) && isObj(a)) return a;
  if (isNull(a) && isObj(b)) return b;
  return null;
}

/**
 * Wire form of a schema node, for the strict output format: every field is present and an empty one
 * is null, objects are closed, and the size of a list and the range of a number are sent as they
 * are. `described` collects what could only be said in words.
 */
function toWire(node: unknown, path = '', described: string[] = []): unknown {
  if (!isObj(node)) return node;
  const out: Json = {};
  const words: string[] = [];
  for (const [k, v] of Object.entries(node)) {
    if (DROPPED.has(k) || HUGE.has(v)) continue;
    if (IN_WORDS[k]) {
      words.push(IN_WORDS[k](v));
      described.push(`${path} ${k}`.trim());
    } else if (k === 'const') out.enum = [v];
    else if (k === 'properties' && isObj(v))
      out[k] = Object.fromEntries(
        Object.entries(v).map(([n, p]) => [n, toWire(p, `${path}.${n}`, described)]),
      );
    else if (k === 'items') out[k] = toWire(v, `${path}[]`, described);
    else if (k === '$defs' && isObj(v))
      out[k] = Object.fromEntries(Object.entries(v).map(([n, p]) => [n, toWire(p, n, described)]));
    else if ((k === 'anyOf' || k === 'oneOf') && Array.isArray(v))
      out.anyOf = v.map((p) => toWire(p, path, described));
    else out[k] = v;
  }
  if (words.length) out.description = [out.description, ...words].filter(Boolean).join('; ');
  if (isObj(out.properties)) {
    const needed = new Set(Array.isArray(node.required) ? (node.required as string[]) : []);
    for (const [name, p] of Object.entries(out.properties)) {
      // One that may be left out is asked for as null instead. `restore` takes that away again.
      if (!needed.has(name) && !nonNullVariant(p))
        out.properties[name] = { anyOf: [p, { type: 'null' }] };
    }
    out.required = Object.keys(out.properties);
    out.additionalProperties = false;
  }
  return out;
}

/** The inverse of `toWire`: null for a nullable field that is missing, and nothing for an optional one. */
function restore(schema: unknown, value: unknown): unknown {
  const inner = nonNullVariant(schema);
  if (inner) return value !== null ? restore(inner, value) : value;
  if (isObj(schema) && isObj(schema.properties) && isObj(value)) {
    const out: Json = { ...value };
    const needed = new Set(Array.isArray(schema.required) ? (schema.required as string[]) : []);
    for (const [name, p] of Object.entries(schema.properties)) {
      if (out[name] === null && !needed.has(name) && !nonNullVariant(p)) delete out[name];
      else if (!(name in out)) {
        if (nonNullVariant(p)) out[name] = null;
      } else {
        out[name] = restore(p, out[name]);
      }
    }
    return out;
  }
  if (isObj(schema) && isObj(schema.items) && Array.isArray(value)) {
    return value.map((v) => restore(schema.items, v));
  }
  return value;
}

export interface OutputFormatSchema {
  /** Sent as `output_config.format.schema`. */
  wire: Record<string, unknown>;
  /** Limits that `wire` states in words only, by path. A reply can break these. */
  described: string[];
  /** Fills nullable properties the model omitted with null, before local zod validation. */
  restore(value: unknown): unknown;
}

/**
 * The JSON schema sent as `output_config.format`, derived from the zod schema, plus the inverse
 * for the reply. The caller still validates against the full zod schema and retries on failure.
 */
export function outputFormatFor(schema: z.ZodType): OutputFormatSchema {
  const full = z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' });
  const described: string[] = [];
  return {
    wire: toWire(full, '', described) as Record<string, unknown>,
    described,
    restore: (value) => restore(full, value),
  };
}

/** Everything about the reply's shape that can be written down, including the bounds not sent. */
export const outputContract = (schema: z.ZodType): string =>
  JSON.stringify(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));

export const outputJsonSchema = (schema: z.ZodType) => outputFormatFor(schema).wire;
