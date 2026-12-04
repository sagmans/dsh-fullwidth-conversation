# Development

## Setup and hooks

Run these commands from the repository root:

```sh
scripts/setup-hooks
node scripts/check.mjs
node scripts/check.mjs smoke
```

The [setup wrapper](../scripts/setup-hooks) calls the
[installer](../scripts/setup-hooks.mjs). The installer links hooks and extension
directories into the default Git hooks directory. It never writes Git
configuration. Custom hooks or a different effective hook path block setup.
Resolve the conflict instead of replacing the existing hook. After a checkout
move, run setup again because links refer to that checkout.

Shared hook entrypoints and [library](../.githooks/lib/run-local.sh) come from a
shared template. Update them at that source, not in this repository.
Without authorized upstream access, report required shared changes to the
maintainer rather than editing these copies.
The repository owns [staged checks](../.githooks/pre-commit.d/20-source),
[merge checks](../.githooks/pre-merge-commit.d/20-source), and
[push checks](../.githooks/pre-push.d/20-project).
Generic checks run before these extensions.

## Native gate

The [native checker](../scripts/check.mjs) owns command modes, tool arguments,
format rules, and validation bounds. It uses Node.js, Deno, shfmt, and
shellcheck at the versions pinned in [mise.toml](../mise.toml), and fails closed
when a required tool is missing or below its floor. Those pins govern local
validation tools and stay separate from the consumer runtime floor declared in
[package.json](../package.json) (`engines.node`). The checker does not install
packages or rewrite source.

The full gate covers syntax, static lint, source hygiene (including `LICENSE`),
JSON shape, locale-key parity, privacy patterns, distribution, license parity,
compatibility contract checks, and module registration. Specifically, it
enforces:

- private scoped ESM identity (`"private": true`), `"license": "MIT"`, and
  distributed [LICENSE](../LICENSE) text;
- empty `dependencies`, `devDependencies`, `optionalDependencies`, and bundled
  dependencies;
- `engines.node` (`>=X.Y.Z`) and bounded `engines.dsh` (`>=lower <upper-0`, no
  single-version pins, `-0` lower bounds, or alpha targets);
- `peerDependencies` declaring only `@deepseek-ai/dsh-web-app` matching
  `engines.dsh`;
- `dsh.compatibility` matching `engines.dsh`, recording at least one non-alpha
  `compatible` entry in `dshReleases` covered under strict peer resolution,
  rejecting any `incompatible` entry inside the DSH range, and listing
  `profiles` as `web` and `desktop`.

The smoke mode runs the same gate. Semantic JavaScript type checking requires
application declarations and is not part of this gate.

For the exact staged source, run:

```sh
node scripts/check.mjs staged
```

Staged mode reads the selected index, including the hook-provided index for a
partial commit. It checks selected source files (including `LICENSE`), not the
full package contract. Full mode also reads local hook extensions, including
ignored local wrappers. A failure in such a wrapper is still a local gate
failure.

## Documentation and quality

Run the shared Markdown rules against the documentation:

```sh
markdownlint-cli2 --config .githooks/lib/markdownlint.jsonc AGENTS.md README.md 'docs/**/*.md'
```

The shared [Markdown gate](../.githooks/lib/checks/markdown.sh) reads staged
Markdown rather than unrelated worktree edits. Its configuration owns lint rules.
The [tool helper](../.githooks/lib/tools.sh) owns scanner requirements.
Missing tools and scanner errors block the relevant gate.

Commit and push gates also enforce secrets, signatures, DCO, and the
[commit convention](../.githooks/GIT_CONVENTION.md). Source-security, complexity,
dependency, and workflow scans apply to the relevant pushed files.
Keep these gates unchanged during documentation-only work.

## Evidence limits

Module smoke proves one client registration, manifest contract validity, and an
importable Host export. It does not run the factory or prove DSH runtime
compatibility loading, CSS, DOM effects, cleanup, or panel layout. There is no
separate unit-test suite in this repository.

For runtime or compatibility changes, exercise the installed bundle in an
isolated scratch `DSH_HOME` `web` profile (never mutating live
`~/.dsh/profiles/*`). Verify zero compatibility warnings from
`dsh plugin --profile web list`, verify incompatibility rejection against a
mismatched runtime version, and inspect the live Web UI for stylesheet
injection, conversation width custom-property overrides, console cleanliness,
sidebar layout, handle visibility, narrow windows, and disposal. Include another
panel that uses the handle attribute when changing selectors. For
documentation-only changes, re-read the final text, resolve relative links, and
run the Markdown and native gates. For code comments, also prove executable
equivalence against the base source.
