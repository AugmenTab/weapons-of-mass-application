/**
 * Whether two names of a skill mean the same, and whether one is a kind of the other.
 *
 * Both are written down here, name by name. Nothing is guessed from words that look alike: Java is
 * not JavaScript, React is not React Native, and work on backends is not work on distributed
 * systems. A name that is not here stands only for itself.
 *
 * - The same skill under another name counts in full: its dates, who wrote it, and a veto on it.
 * - A kind of something shows that the broader thing was done, and nothing more. PostgreSQL is a
 *   relational database, but its dates say nothing about time with databases, and a broad skill
 *   says nothing about a narrow one.
 */

const plain = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‐-―]/g, '-')
    .replace(/[()“”"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.,;:]+$/, '');

/** The first name stands for the others. */
const SAME: readonly (readonly string[])[] = [
  ['go', 'golang', 'go lang'],
  ['typescript', 'ts'],
  ['javascript', 'js', 'ecmascript'],
  ['c#', 'c sharp', 'csharp'],
  ['c++', 'cpp'],
  ['f#', 'f sharp', 'fsharp'],
  ['.net', 'dotnet', 'dot net'],
  ['standard ml', 'sml'],
  ['react', 'react.js', 'reactjs'],
  ['vue', 'vue.js', 'vuejs'],
  ['node.js', 'node', 'nodejs'],
  ['next.js', 'nextjs'],
  ['postgresql', 'postgres', 'postgre sql'],
  ['elasticsearch', 'elastic search'],
  ['kubernetes', 'k8s'],
  ['aws', 'amazon web services', 'aws cloud'],
  ['gcp', 'google cloud', 'google cloud platform', 'google gcp'],
  ['azure', 'microsoft azure'],
  ['ci/cd', 'cicd', 'ci/cd pipelines', 'ci/cd systems'],
  ['infrastructure as code', 'infrastructure-as-code', 'iac'],
  ['html', 'html5'],
  ['css', 'css3'],
  ['rest apis', 'rest api', 'restful apis', 'restful api', 'rest', 'rest services'],
  ['api integrations', 'api integration', 'third-party api integrations'],
  ['machine learning', 'ml', 'ml engineering', 'machine learning engineering'],
  ['llms', 'llm', 'large language models'],
  ['llm integration', 'llm integrations', 'integrating llms'],
  ['agent workflows', 'agentic workflows', 'ai agent workflows'],
  ['evaluation harnesses', 'evaluation suites', 'evaluation harness', 'evaluation suite'],
  ['property-based testing', 'property based testing', 'property testing', 'property tests'],
  ['integration testing', 'integration tests'],
  ['unit testing', 'unit tests'],
  ['type-driven modeling', 'type-driven modelling', 'type driven modeling', 'type-driven design'],
  ['distributed systems', 'distributed system', 'distributed systems concepts'],
  ['version control', 'version control systems', 'source control'],
  ['relational databases', 'relational database', 'sql databases', 'rdbms'],
  ['databases', 'database', 'database technologies'],
  ['containers', 'containerization', 'containerisation', 'container technologies'],
  ['apis', 'web apis', 'http apis', 'building apis', 'api development', 'backend apis'],
  ['automated testing', 'automated tests', 'test automation', 'software testing', 'testing'],
  ['functional programming', 'functional languages', 'functional programming languages'],
  ['statically typed languages', 'typed languages', 'statically-typed languages'],
  ['backend languages', 'backend language', 'backend programming languages'],
  ['programming languages', 'programming language'],
  ['ai agents', 'llm agents', 'llm-based agents', 'agentic systems', 'agents'],
];
const NAME = new Map(SAME.flatMap(([first, ...rest]) => rest.map((r) => [r, first!] as const)));

const FUNCTIONAL = ['haskell', 'purescript', 'ocaml', 'f#', 'elm', 'gleam', 'elixir', 'clojure'];
const TYPED = ['haskell', 'purescript', 'ocaml', 'f#', 'elm', 'gleam', 'rust', 'go', 'java', 'c#'];
const TYPED_TOO = ['typescript', 'kotlin', 'scala', 'swift', 'c++'];
const SERVER = ['haskell', 'go', 'java', 'c#', 'rust', 'python', 'ruby', 'kotlin', 'scala'];
const SERVER_TOO = ['elixir', 'gleam', 'clojure', 'ocaml', 'f#'];
const LANGUAGES = new Set([
  ...[FUNCTIONAL, TYPED, TYPED_TOO, SERVER, SERVER_TOO].flat(),
  ...['javascript', 'php', 'c', 'zig', 'mercury', 'standard ml'],
]);
/** What each is a kind of. One step only: a kind of a kind is written out. */
const KINDS: Readonly<Record<string, readonly string[]>> = {
  postgresql: ['relational databases', 'databases', 'sql'],
  mysql: ['relational databases', 'databases', 'sql'],
  'relational databases': ['databases'],
  'rest apis': ['apis'],
  git: ['version control'],
  docker: ['containers'],
  linux: ['unix'],
  'property-based testing': ['automated testing'],
  'integration testing': ['automated testing'],
  'unit testing': ['automated testing'],
  'llm integration': ['llms', 'llm apis'],
  'agent workflows': ['ai agents'],
};

const WORK = /\b(?:engineering|engineers?|developers?|programming|development)\b/g;
/** Said of nearly any skill, and no part of its name. */
const AROUND =
  /^(?:(?:professional|production(?:-grade|-quality)?|commercial|industry|modern|hands-on)\s+)+(?=\S)|\s+(?:experience|expertise|skills?|knowledge|proficiency|related services)$|-related services$/g;
/** Areas of work, where the noun behind the area changes nothing: a backend engineer builds backends. */
const AREAS: readonly [RegExp, string][] = [
  [/^back[- ]?end\b/, 'backend'],
  [/^front[- ]?end\b/, 'frontend'],
  [/^full[- ]?stack\b/, 'full stack'],
];
const OF_AREA = /^(?:(?:web|software|development|systems?|services|applications?|apps?|work)\s*)*$/;

/** One key for all names of a skill. */
export function competencyKey(name: string): string {
  let s = plain(name);
  if (NAME.has(s)) return NAME.get(s)!;
  for (let was = ''; was !== s;) {
    was = s;
    s = s.replace(AROUND, '').trim();
  }
  if (NAME.has(s)) return NAME.get(s)!;
  for (const [area, key] of AREAS)
    if (area.test(s) && OF_AREA.test(s.replace(area, '').replace(WORK, 'development').trim()))
      return `${key} development`;
  if (/^software (?:engineering|engineers?|developers?|programming|development)$/.test(s))
    return SOFTWARE;
  // "Haskell development" is Haskell. "Data engineering" is not data.
  const language = s.replace(/\s+(?:programming(?: language)?|development|language)$/, '');
  const key = NAME.get(language) ?? language;
  return LANGUAGES.has(key) ? key : s;
}
/** Work on software as such, which every engineering job is. */
export const SOFTWARE = 'software development';

/** Praise and fillers that make no other skill of it. */
const EMPTY = /^(?:an?|the|core|modern|strong|solid|deep|basic|general)\s+(?=\S)/;
/** Doing the thing itself, which every use of a skill in paid work is. */
const DOING = ['building', 'developing', 'writing', 'using', 'implementing'];
/** Work or a size that an entry with the bare name does not show. */
const BEYOND = [
  ...['designing', 'architecting', 'operating', 'running', 'maintaining', 'scaling', 'leading'],
  ...['managing', 'supporting', 'optimizing', 'debugging', 'integrating', 'deploying'],
];
const SIZE =
  /^(?:(?:very )?(?:large|high|massive|web|internet|planet)[- ]scale|complex|scalable|reliable|(?:highly|high)[- ]available|high[- ]availability|fault[- ]tolerant|resilient)\s+(?=\S)/;
const AT_SIZE = /\s+at (?:very )?(?:large |high |massive )?scale$/;
const VERBS = new RegExp(
  `^((?:${[...DOING, ...BEYOND].join('|')})(?:(?:, and |, | and |/)(?:${[...DOING, ...BEYOND].join('|')}))*)\\s+(?=\\S)`,
);
/** Examples in brackets, also when the closing one was not taken along. An "or" in them is no example. */
const EXAMPLES = /\s*\((?:(?:e\.?g\.?|i\.e\.|such as|like|including)[\s,:][^)]*|[^)]*\betc\.?)\)?$/;

/** "Relational databases such as PostgreSQL" asks for relational databases. */
const SUCH_AS = /,?\s+(?:such as|like|including)\s+\S.*$/;
/** The groundwork of a skill is a part of it. Its internals are not. */
const GROUNDWORK = /\s+(?:fundamentals|basics|concepts|principles|paradigms)$/;
/** Longer names that postings use, beside those above. `evaluation/10` did not know them. */
const LONGER: ReadonlyMap<string, string> = new Map(
  (
    [
      ['backend development', 'server-side', 'server side', 'server-side development'],
      ['backend development', 'server-side programming', 'server-side logic', 'server-side code'],
      ['backend development', 'backend technologies', 'back-end technologies'],
      [
        'relational databases',
        'relational database systems',
        'relational database management systems',
      ],
      [
        'relational databases',
        'relational data stores',
        'sql database',
        'relational database technologies',
      ],
      ['databases', 'database systems'],
      [
        'statically typed languages',
        'statically typed programming languages',
        'strongly typed languages',
      ],
      [
        'statically typed languages',
        'strongly-typed languages',
        'statically-typed programming languages',
      ],
      ['functional programming', 'functional language', 'functional programming language'],
      ['containers', 'container', 'containerized applications', 'containerized deployments'],
      ['docker', 'docker containers', 'docker containerization'],
      [
        'linux',
        'linux systems',
        'linux environments',
        'linux environment',
        'linux/unix',
        'unix/linux',
      ],
      ['git', 'git version control', 'git workflows'],
      ['postgresql', 'postgresql databases', 'postgres databases', 'postgresql database'],
      ['html/css', 'html and css', 'html & css', 'css/html', 'css and html'],
      ['automated testing', 'testing practices', 'writing tests', 'automated test suites'],
      ['agent workflows', 'agentic ai workflows'],
    ] as const
  ).flatMap(([first, ...rest]) => rest.map((r) => [r, first] as const)),
);

/**
 * The bare skill in a name as a posting writes it, and whether the posting asks for more than that:
 * "core distributed systems" is distributed systems, and "operating large-scale distributed
 * systems" is more than an entry with that name shows. Only whole words of the lists above are taken
 * off, so no name is ever found inside another one.
 */
export function bareSkill(name: string): { skill: string; more: boolean } {
  let s = plain(name.replace(EXAMPLES, ''));
  let more = false;
  for (let was = ''; was !== s;) {
    was = s;
    s = LONGER.get(s) ?? s;
    if (NAME.has(s)) break;
    s = s.replace(EMPTY, '').replace(SUCH_AS, '').replace(GROUNDWORK, '');
    if (SIZE.test(s) || AT_SIZE.test(s)) {
      more = true;
      s = s.replace(SIZE, '').replace(AT_SIZE, '');
    }
    const verbs = VERBS.exec(s);
    if (verbs) {
      more ||= verbs[1]!.split(/, and |, | and |\//).some((v) => BEYOND.includes(v));
      s = s.slice(verbs[0].length);
    }
  }
  return { skill: s, more };
}

/** What one entry of a profile names: itself and, for "HTML/CSS", each part. */
const keysOf = (entry: string): string[] => {
  const whole = competencyKey(entry);
  const parts = whole === plain(entry) && !NAME_OR_FIRST.has(whole) ? whole.split('/') : [];
  return parts.length > 1 ? [whole, ...parts.map(competencyKey)] : [whole];
};
const NAME_OR_FIRST = new Set(SAME.map(([first]) => first!));

export const sameCompetency = (a: string, b: string): boolean =>
  competencyKey(a) === competencyKey(b);
/** Whether an entry of the profile is about this skill, under whatever name. */
export const isAbout = (entry: string, skill: string): boolean =>
  keysOf(entry).includes(competencyKey(skill));

/** Whether an entry of the profile is one kind of the broader thing that is asked for. */
export function isKindOf(entry: string, broader: string): boolean {
  const want = competencyKey(broader);
  return keysOf(entry).some((k) => {
    if (KINDS[k]?.includes(want)) return true;
    if (!LANGUAGES.has(k)) return false;
    return (
      want === 'programming languages' ||
      (want === 'functional programming' && FUNCTIONAL.includes(k)) ||
      (want === 'statically typed languages' && [...TYPED, ...TYPED_TOO].includes(k)) ||
      (want === 'backend languages' && [...SERVER, ...SERVER_TOO].includes(k))
    );
  });
}
