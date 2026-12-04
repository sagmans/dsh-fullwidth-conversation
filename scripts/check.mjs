import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createContext, Script } from 'node:vm';

// Bounds keep local gates deterministic without installing project dependencies.
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 30_000;
const MAX_FILES = 300;
const MAX_BYTES = 10_000_000;
const SOURCE_FILE = /^(?:LICENSE|.+\.(?:js|mjs|json|yml|toml|svg|md))$/u;
const LOCAL_SHELL = /^(?:scripts\/setup-hooks|\.githooks\/[^/]+\.d\/[^/]+|(?!\.githooks\/).+\.sh)$/u;
const TEMPLATE_SHELL = /^scripts\/setup-hooks$/u;
const BASH_SHEBANG = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?bash|\/\S*\/bash)(?:\s|$)/u;
// Pinned gate binaries and config live in mise.toml so stale global tools fail closed.
const MISE_CONFIG = 'mise.toml';
const EXACT_VERSION = /^(\d+)\.(\d+)\.(\d+)$/u;
const PRIVATE_DIST_PATTERNS = [
  /^(?:scripts|\.githooks|\.git|node_modules)(?:\/|$)/u,
  /(?:^|\/)(?:\.?mise(?:\.[^/]+)?\.toml|(?:\.mise|mise)\/config\.toml)$/u,
  /(?:\.env|\.log$|\.tgz$)/u,
];
const NODE_CHECK_ARGS = ['--check', '--input-type=module'];
const SHELLCHECK_ARGS = ['--norc', '--external-sources', '--severity=style'];
const SHFMT_ARGS = ['-d', '-i', '0'];
const DENO_FMT_ARGS = [
  'fmt',
  '--no-config',
  '--no-editorconfig',
  '--indent-width',
  '2',
  '--line-width',
  '120',
  '--single-quote',
  '--ext',
  'js',
  '-',
];
const DENO_LINT_ARGS = ['lint', '--no-config', '--ext', 'js', '-'];
let toolFloors;
const verifiedTools = new Set();
const LOCAL_HOOK_DIRS = ['pre-commit.d', 'pre-merge-commit.d', 'pre-push.d'];
const EXCLUDED_DIRS = new Set(['.git', 'node_modules', '.githooks']);
const MODES = new Set(['full', 'staged', 'smoke']);
const PRIVACY_PATTERNS = [
  /\/(?:Users|home)\/[A-Za-z0-9_.-]+\//u,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/u,
];
const UNSAFE_SOURCE = /\b(?:eval\s*\(|new\s+Function\s*\(|document\.write\s*\()/u;
const REQUIRED_FILES = ['index.js', 'client.js', 'cordis.patch.yml', 'icon.svg', 'LICENSE', 'README.md'];
const EXPECTED_LICENSE = 'MIT';
const LICENSE_HEADER = 'MIT License\n';
const LICENSE_COPYRIGHT = /^Copyright \(c\) \d{4}(?:-\d{4})? \S.+$/mu;
const LICENSE_PERMISSION_CLAUSE = 'Permission is hereby granted, free of charge,';
const FORBIDDEN_DEP_MAP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies'];
const FORBIDDEN_BUNDLED_DEP_KEYS = ['bundledDependencies', 'bundleDependencies'];
const EXPECTED_DSH_PEER = '@deepseek-ai/dsh-web-app';
const EXPECTED_PROFILES = ['web', 'desktop'];
const COMPATIBLE_RELEASE_STATUS = 'compatible';
const INCOMPATIBLE_RELEASE_STATUS = 'incompatible';
const DSH_RELEASE_STATUSES = new Set([COMPATIBLE_RELEASE_STATUS, INCOMPATIBLE_RELEASE_STATUS, 'untested']);
const RANGE_CLAUSE_SEPARATOR = ' || ';
const LOWER_BOUND_PREFIX = '>=';
const UPPER_BOUND_PREFIX = '<';
const PRE_ZERO = 0;
const PRE_RC = 1;
const PRE_STABLE = 2;
// Parses stable, `-0`, or `-rc.N` versions into sortable 5-tuples; rejects alphas and leading zeros.
const SEMVER_VERSION =
  /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<pre>0|rc\.(?<rc>0|[1-9]\d*)))?$/u;
const mode = process.argv[2] ?? 'full';
const IS_STAGED = mode === 'staged';

/** A single boundary error keeps command output useful without printing source secrets. */
class CheckError extends Error {}

/** Native subprocesses are bounded and never invoke a shell. */
function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: MAX_BYTES,
    ...options,
  });
  if (result.error || result.status !== 0) {
    throw new CheckError(
      `${command} failed (${result.error?.code ?? result.status}): ${(result.stderr || result.stdout || '').trim()}`,
    );
  }
  return result.stdout;
}

/** Symlinks are rejected so package checks cannot escape this checkout. */
function filesUnder(directory = ROOT) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue;
    const path = resolve(directory, entry.name);
    if (entry.isSymbolicLink()) throw new CheckError(`symlink is not distributable: ${relative(ROOT, path)}`);
    if (entry.isDirectory()) files.push(...filesUnder(path));
    else if (entry.isFile()) files.push(relative(ROOT, path));
    if (files.length > MAX_FILES) throw new CheckError('source file count exceeds validation bound');
  }
  return files;
}

/** Index reads match partial commits rather than unrelated working-tree edits. */
function read(path, staged = IS_STAGED) {
  const text = staged
    ? run('git', ['show', `:${path}`], {
      env: { ...process.env, GIT_INDEX_FILE: process.env.PROJECT_HOOK_INDEX_FILE ?? process.env.GIT_INDEX_FILE },
    })
    : readFileSync(resolve(ROOT, path), 'utf8');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new CheckError(`file exceeds validation bound: ${path}`);
  return text;
}

/** Enforce exact X.Y.Z triples so floating expressions or pre-releases fail closed. */
function parseExactVersion(text) {
  const match = EXACT_VERSION.exec(text);
  return match ? match.slice(1).map(Number) : null;
}

/**
 * Inspect only the first version-like token in CLI output (for example `deno --version`,
 * which also prints V8 and TypeScript) so a rejected pre-release or 4-part version cannot
 * fall through and match a later line.
 */
function parseVersion(text) {
  const token = /(?:^|[^\d.])(\d+\.\d+\.\d+(?:[.-][\w.-]+)?)/u.exec(text)?.[1];
  return token ? parseExactVersion(token) : null;
}

/** Compare equal-length numeric version tuples lexicographically. */
function compareTuples(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/**
 * Single source of truth for tool version floors: read exact `[tools]` pins
 * directly from `mise.toml` (the staged blob in pre-commit mode) so script
 * floors can never drift from the repository pin file.
 */
function loadToolFloors() {
  if (toolFloors) return toolFloors;
  const floors = new Map();
  let inTools = false;
  for (const rawLine of read(MISE_CONFIG).split('\n')) {
    const line = rawLine.replace(/#.*$/u, '').trim();
    if (!line) continue;
    if (line.startsWith('[')) {
      inTools = line === '[tools]';
      continue;
    }
    if (!inTools) continue;
    const match = /^([A-Za-z0-9_-]+)\s*=\s*"([^"]+)"$/u.exec(line);
    if (!match) throw new CheckError(`${MISE_CONFIG}: cannot parse tool pin: ${line}`);
    if (floors.has(match[1])) throw new CheckError(`${MISE_CONFIG}: duplicate pin for ${match[1]}`);
    const parsed = parseExactVersion(match[2]);
    if (!parsed) throw new CheckError(`${MISE_CONFIG}: exact X.Y.Z pin required for ${match[1]}: ${match[2]}`);
    floors.set(match[1], parsed);
  }
  if (floors.size === 0) throw new CheckError(`${MISE_CONFIG}: no [tools] pins found`);
  toolFloors = floors;
  return floors;
}

/**
 * Fail closed when the running Node runtime or an external gate binary is
 * absent or older than its `mise.toml` pin, because stale tools miss rules.
 */
function requireTool(name) {
  if (verifiedTools.has(name)) return;
  const minimum = loadToolFloors().get(name);
  if (!minimum) throw new CheckError(`${MISE_CONFIG}: missing required pin for ${name}`);
  const out = name === 'node' ? process.versions.node : run(name, ['--version']);
  const actual = parseVersion(out);
  if (!actual || compareTuples(actual, minimum) < 0) {
    throw new CheckError(
      `${name} >= ${minimum.join('.')} required (see ${MISE_CONFIG}); found ${actual ? actual.join('.') : 'unknown'}`,
    );
  }
  verifiedTools.add(name);
}

/** Prefix stdin-driven tool errors with the file path so failures stay diagnosable in one pass. */
function runForPath(path, cmd, args, input) {
  try {
    return run(cmd, args, { input });
  } catch (error) {
    if (error instanceof CheckError) throw new CheckError(`${path}: ${error.message}`);
    throw error;
  }
}

/**
 * Enforce shell syntax, ShellCheck style rules, and shfmt formatting on repo
 * shell scripts; `TEMPLATE_SHELL` skips `shfmt` because `scripts/setup-hooks`
 * is a shared template copy whose formatting is owned upstream.
 */
function checkShell(path, text) {
  const shell = BASH_SHEBANG.test(text) ? 'bash' : 'sh';
  runForPath(path, shell, ['-n'], text);
  requireTool('shellcheck');
  runForPath(path, 'shellcheck', [...SHELLCHECK_ARGS, '--source-path', dirname(path), '-'], text);
  if (!TEMPLATE_SHELL.test(path)) {
    requireTool('shfmt');
    runForPath(path, 'shfmt', SHFMT_ARGS, text);
  }
}

/**
 * Check JavaScript syntax on every JS module and enforce pinned Deno formatting
 * and lint on non-vendored source. `deno fmt --check -` exits 0 on stdin even
 * when unformatted, so stdout is compared against the source bytes directly.
 */
function checkJavaScript(path, text) {
  runForPath(path, process.execPath, NODE_CHECK_ARGS, text);
  if (path.startsWith('vendor/')) return;
  requireTool('deno');
  const formatted = runForPath(path, 'deno', DENO_FMT_ARGS, text);
  if (formatted !== text) {
    throw new CheckError(`format: deno fmt diff in ${path}`);
  }
  runForPath(path, 'deno', DENO_LINT_ARGS, text);
  if (!path.startsWith('scripts/') && UNSAFE_SOURCE.test(text)) {
    throw new CheckError(`static lint: dynamic code execution in ${path}`);
  }
}

/** The staged format contract is intentionally small; it never rewrites user changes. */
function checkSource(path) {
  const text = read(path);
  if (!path.startsWith('vendor/')) {
    if (!text.endsWith('\n') || /\r|[\t ]+$/mu.test(text)) {
      throw new CheckError(`format: require LF, final newline, no trailing whitespace: ${path}`);
    }
    if (/^(?:<{7}|={7}|>{7})(?: |$)/mu.test(text)) throw new CheckError(`unresolved conflict: ${path}`);
    if (PRIVACY_PATTERNS.some((pattern) => pattern.test(text))) {
      throw new CheckError(`privacy: sensitive content or personal path in ${path}`);
    }
  }
  if (LOCAL_SHELL.test(path)) checkShell(path, text);
  if (path.endsWith('.json')) JSON.parse(text);
  if (/\.(?:js|mjs)$/u.test(path)) checkJavaScript(path, text);
}

/** Reject null, primitives, and arrays when inspecting structured manifest fields. */
function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse stable, `-0`, or `-rc.N` SemVer strings into sortable tuples; rejects alphas. */
function parseSemver(text) {
  const groups = typeof text === 'string' ? SEMVER_VERSION.exec(text)?.groups : null;
  if (!groups) return null;
  const preKind = groups.pre === undefined ? PRE_STABLE : groups.pre === '0' ? PRE_ZERO : PRE_RC;
  return {
    tuple: [Number(groups.major), Number(groups.minor), Number(groups.patch), preKind, Number(groups.rc ?? 0)],
    preKind,
  };
}

/** Reject pins, alpha or `-0` lower bounds, and ranges missing a `-0` prerelease ceiling. */
function parseDshRangeClause(clause, field) {
  const parts = clause.split(' ');
  const lower = parts.length === 2 && parts[0].startsWith(LOWER_BOUND_PREFIX)
    ? parseSemver(parts[0].slice(LOWER_BOUND_PREFIX.length))
    : null;
  const upper = parts.length === 2 && parts[1].startsWith(UPPER_BOUND_PREFIX)
    ? parseSemver(parts[1].slice(UPPER_BOUND_PREFIX.length))
    : null;
  if (!lower || lower.preKind === PRE_ZERO || !upper || upper.preKind !== PRE_ZERO) {
    throw new CheckError(
      `manifest: ${field} must use bounded >=lower <upper-0 range without alpha or -0 lower bounds: ${clause}`,
    );
  }
  if (compareTuples(lower.tuple, upper.tuple) >= 0) {
    throw new CheckError(`manifest: ${field} lower bound must precede upper -0 ceiling: ${clause}`);
  }
  return { lower, upper };
}

/** Parse one or more `||`-separated bounded DSH range clauses. */
function parseDshRange(range, field) {
  if (typeof range !== 'string' || !range || range !== range.trim()) {
    throw new CheckError(`manifest: ${field} must be a trimmed non-empty range string`);
  }
  return range.split(RANGE_CLAUSE_SEPARATOR).map((clause) => parseDshRangeClause(clause, field));
}

/** Match DSH runtime `engines.dsh` semantics (`includePrerelease: true`). */
function clauseCoversDsh(clause, release) {
  return compareTuples(release.tuple, clause.lower.tuple) >= 0 && compareTuples(release.tuple, clause.upper.tuple) < 0;
}

/** Match strict npm/pnpm peer resolution where prereleases only match their own core tuple. */
function clauseCoversStrictPeer(clause, release) {
  if (!clauseCoversDsh(clause, release)) return false;
  if (release.preKind === PRE_STABLE) return true;
  return clause.lower.preKind === PRE_RC &&
    compareTuples(release.tuple.slice(0, 3), clause.lower.tuple.slice(0, 3)) === 0;
}

/** Reject runtime, dev, optional, and bundled dependency fields so zero packages are pulled in. */
function checkForbiddenDependencies(manifest) {
  for (const key of FORBIDDEN_DEP_MAP_KEYS) {
    if (!Object.hasOwn(manifest, key)) continue;
    if (!isPlainObject(manifest[key]) || Object.keys(manifest[key]).length > 0) {
      throw new CheckError(`dependency review required: ${key} must remain empty`);
    }
  }
  for (const key of FORBIDDEN_BUNDLED_DEP_KEYS) {
    if (!Object.hasOwn(manifest, key)) continue;
    if (!Array.isArray(manifest[key]) || manifest[key].length > 0) {
      throw new CheckError(`dependency review required: ${key} must remain empty`);
    }
  }
}

/** Distribution is an explicit allowlist, not whatever happens to be in a checkout. */
function checkManifestShape(manifest) {
  if (manifest.type !== 'module' || typeof manifest.name !== 'string' || !/^@[^/]+\/[^/]+$/u.test(manifest.name)) {
    throw new CheckError('manifest: require scoped ESM package');
  }
  if (manifest.private !== true) {
    throw new CheckError('manifest: package must remain private');
  }
  if (typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(manifest.version)) {
    throw new CheckError('manifest: require a valid release version');
  }
  checkForbiddenDependencies(manifest);
  if (!Array.isArray(manifest.files) || !manifest.files.length) {
    throw new CheckError('manifest: missing distribution allowlist');
  }
}

/** Keep MIT metadata and the distributed LICENSE text synchronized. */
function checkLicense(manifest) {
  if (manifest.license !== EXPECTED_LICENSE) {
    throw new CheckError(`manifest: license must be ${EXPECTED_LICENSE}`);
  }
  const text = read('LICENSE');
  if (!text.startsWith(LICENSE_HEADER) || !LICENSE_COPYRIGHT.test(text) || !text.includes(LICENSE_PERMISSION_CLAUSE)) {
    throw new CheckError('manifest: LICENSE must contain the MIT header, copyright notice, and grant clause');
  }
}

/** Enforce explicit Node floor and bounded DSH runtime range. */
function checkEngines(manifest) {
  if (!isPlainObject(manifest.engines)) {
    throw new CheckError('manifest: missing engines object');
  }
  const node = manifest.engines.node;
  if (
    typeof node !== 'string' || !node.startsWith(LOWER_BOUND_PREFIX) ||
    parseSemver(node.slice(LOWER_BOUND_PREFIX.length))?.preKind !== PRE_STABLE
  ) {
    throw new CheckError('manifest: engines.node must declare a >=X.Y.Z floor');
  }
  return parseDshRange(manifest.engines.dsh, 'engines.dsh');
}

/** Keep peer dependencies limited to the Web UI surface and aligned with `engines.dsh`. */
function checkPeerDependencies(manifest, expectedRange) {
  if (!isPlainObject(manifest.peerDependencies)) {
    throw new CheckError('manifest: missing peerDependencies object');
  }
  const keys = Object.keys(manifest.peerDependencies);
  if (keys.length !== 1 || keys[0] !== EXPECTED_DSH_PEER) {
    throw new CheckError(`dependency review required: peerDependencies must declare only ${EXPECTED_DSH_PEER}`);
  }
  if (manifest.peerDependencies[EXPECTED_DSH_PEER] !== expectedRange) {
    throw new CheckError(`manifest: peerDependencies[${EXPECTED_DSH_PEER}] must match engines.dsh`);
  }
}

/** Verify that target profiles stay bounded to the supported Web UI hosts. */
function checkProfiles(profiles) {
  const seen = Array.isArray(profiles) ? new Set(profiles) : null;
  if (!seen || profiles.length !== EXPECTED_PROFILES.length || EXPECTED_PROFILES.some((name) => !seen.has(name))) {
    throw new CheckError(`manifest: dsh.compatibility.profiles must match [${EXPECTED_PROFILES.join(', ')}]`);
  }
}

/** Confirm recorded releases are non-alpha and consistent with the declared range. */
function checkDshReleases(releases, clauses) {
  if (!isPlainObject(releases) || Object.keys(releases).length === 0) {
    throw new CheckError('manifest: dsh.compatibility.dshReleases must be a non-empty object');
  }
  let compatibleCount = 0;
  for (const [version, status] of Object.entries(releases)) {
    const parsed = parseSemver(version);
    if (!parsed || parsed.preKind === PRE_ZERO) {
      throw new CheckError(`manifest: invalid or alpha DSH release version in dshReleases: ${version}`);
    }
    if (!DSH_RELEASE_STATUSES.has(status)) {
      throw new CheckError(`manifest: invalid dshReleases status for ${version}`);
    }
    if (status === INCOMPATIBLE_RELEASE_STATUS && clauses.some((clause) => clauseCoversDsh(clause, parsed))) {
      throw new CheckError(`manifest: incompatible release ${version} falls inside dsh.compatibility.dsh`);
    }
    if (status !== COMPATIBLE_RELEASE_STATUS) continue;
    if (!clauses.some((clause) => clauseCoversStrictPeer(clause, parsed))) {
      throw new CheckError(`manifest: compatible release ${version} falls outside dsh.compatibility.dsh`);
    }
    compatibleCount += 1;
  }
  if (compatibleCount === 0) {
    throw new CheckError('manifest: dsh.compatibility.dshReleases must record at least one compatible release');
  }
}

/** Enforce aligned engines, Web UI peer, and `dsh.compatibility` metadata as one contract. */
function checkCompatibility(manifest) {
  const clauses = checkEngines(manifest);
  checkPeerDependencies(manifest, manifest.engines.dsh);
  const compatibility = manifest.dsh?.compatibility;
  if (!isPlainObject(compatibility)) {
    throw new CheckError('manifest: missing dsh.compatibility object');
  }
  if (compatibility.dsh !== manifest.engines.dsh) {
    throw new CheckError('manifest: dsh.compatibility.dsh must match engines.dsh');
  }
  checkDshReleases(compatibility.dshReleases, clauses);
  checkProfiles(compatibility.profiles);
}

/** Reject traversal before matching so distribution entries cannot escape the package. */
function distributionMatches(pattern, files) {
  if (
    typeof pattern !== 'string' || pattern.startsWith('/') || pattern.includes('..') || !/^[\w./*-]+$/u.test(pattern)
  ) throw new CheckError('manifest: unsafe distribution path');
  const matcher = new RegExp(
    `^${pattern.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replaceAll('*', '[^/]*')}(?:/.*)?$`,
    'u',
  );
  const matches = files.filter((file) => matcher.test(file));
  if (!matches.length) throw new CheckError(`manifest: empty distribution entry ${pattern}`);
  return matches;
}

/** Files must be explicitly distributable before exports can expose them. */
function checkDistribution(manifest, files) {
  const listed = new Set();
  for (const pattern of manifest.files) {
    const matches = distributionMatches(pattern, files);
    for (const path of matches) {
      if (PRIVATE_DIST_PATTERNS.some((pattern) => pattern.test(path))) {
        throw new CheckError(`manifest: private tooling in distribution: ${path}`);
      }
      listed.add(path);
    }
  }
  for (const path of REQUIRED_FILES) {
    if (!listed.has(path)) throw new CheckError(`manifest: required artifact not distributed: ${path}`);
  }
  return listed;
}

/** An export must exist in the publishable file set, not only the working tree. */
function checkExports(manifest, files, listed) {
  const targets = Object.values(manifest.exports ?? {});
  if (!targets.length || manifest.exports['.'] !== './index.js' || manifest.exports['./client'] !== './client.js') {
    throw new CheckError('manifest: missing host/client exports');
  }
  for (const target of targets) {
    if (typeof target !== 'string' || !target.startsWith('./')) {
      throw new CheckError('manifest: exports must be local file targets');
    }
    const pattern = target.slice(2);
    const matcher = new RegExp(`^${pattern.replaceAll('.', '\\.').replaceAll('*', '[^/]*')}$`, 'u');
    const matches = files.filter((path) => matcher.test(path));
    if (!matches.length || matches.some((path) => !listed.has(path))) {
      throw new CheckError(`manifest: export missing from distribution: ${target}`);
    }
  }
}

/** Shared package identity and locale keys prevent activation and translation drift. */
function checkLoaderMetadata(manifest, files, listed) {
  if (manifest.dsh?.bundle?.patch !== './cordis.patch.yml' || manifest.dsh?.client?.platform !== 'web') {
    throw new CheckError('manifest: missing bundle/client contract');
  }
  const patch = read('cordis.patch.yml');
  if (!patch.includes(manifest.name)) throw new CheckError('patch package name does not match manifest');
  const locales = files.filter((path) => /^locale\/[^/]+\.json$/u.test(path));
  const localeKeys = locales.map((path) => Object.keys(JSON.parse(read(path))).sort().join('\n'));
  if (locales.length < 2 || new Set(localeKeys).size !== 1) {
    throw new CheckError('locale dictionaries must have matching keys');
  }
  for (const path of files.filter((file) => file.startsWith('vendor/'))) {
    if (!listed.has(path)) throw new CheckError(`vendor asset missing from distribution: ${path}`);
  }
}

/** Keep each failure category independent so scanner complexity remains bounded. */
function checkManifest(files) {
  const manifest = JSON.parse(read('package.json'));
  checkManifestShape(manifest);
  checkCompatibility(manifest);
  const listed = checkDistribution(manifest, files);
  checkLicense(manifest);
  checkExports(manifest, files, listed);
  checkLoaderMetadata(manifest, files, listed);
  return manifest;
}

/** Registration catches loader drift without application dependencies, but cannot prove DOM effects. */
function smoke(manifest) {
  let registrations = 0;
  const loader = {
    load(definition) {
      registrations += 1;
      if (definition.id !== manifest.name || typeof definition.factory !== 'function') {
        throw new CheckError(
          'client loader contract mismatch',
        );
      }
    },
  };
  const context = createContext({ __ModuleLoader__: loader, window: { __ModuleLoader__: loader } });
  new Script(read('client.js'), { filename: 'client.js' }).runInContext(context, { timeout: TIMEOUT_MS });
  if (registrations !== 1) throw new CheckError('client must register exactly once');
  const result = run(process.execPath, [
    '--input-type=module',
    '-e',
    "const m = await import('./index.js'); if (typeof m.apply !== 'function') process.exit(1); console.log('host export OK');",
  ]);
  process.stdout.write(result);
  console.log('client registration OK (browser effects require live UI verification)');
}

try {
  if (!MODES.has(mode) || process.argv.length > 3) {
    throw new CheckError('usage: node scripts/check.mjs [full|staged|smoke]');
  }
  if (mode === 'staged') {
    const output = run('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], {
      env: { ...process.env, GIT_INDEX_FILE: process.env.PROJECT_HOOK_INDEX_FILE ?? process.env.GIT_INDEX_FILE },
    });
    const paths = output.split('\0').filter((path) =>
      path && (LOCAL_SHELL.test(path) || (SOURCE_FILE.test(path) && !path.startsWith('.githooks/')))
    );
    if (paths.length > 0) {
      requireTool('node');
      for (const path of paths) checkSource(path);
    }
    console.log(`PASS staged format/lint/syntax/privacy (${paths.length} files)`);
  } else {
    requireTool('node');
    const files = filesUnder();
    const hookFiles = LOCAL_HOOK_DIRS.flatMap((directory) =>
      readdirSync(resolve(ROOT, '.githooks', directory)).map((name) => `.githooks/${directory}/${name}`)
    );
    for (const path of [...files, ...hookFiles].filter((file) => SOURCE_FILE.test(file) || LOCAL_SHELL.test(file))) {
      checkSource(path);
    }
    const manifest = checkManifest(files);
    smoke(manifest);
    console.log(
      `PASS ${mode}: syntax/static lint, JSON shape/locale keys, privacy, license/compatibility, distribution, module smoke`,
    );
  }
} catch (error) {
  console.error(`FAIL check (${mode}): ${error.message}`);
  process.exitCode = 1;
}
