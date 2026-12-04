# Repository guide

This bundle changes conversation width through browser CSS.
The Host entry exists for bundle activation, not application behavior.

## Runtime map

- [client.js](client.js) owns the stylesheet and its disposal.
- [index.js](index.js) is the empty Host entry.
- [package.json](package.json) owns exports, distribution, license, engines,
  peer, and DSH compatibility metadata.
- [cordis.patch.yml](cordis.patch.yml) owns bundle registration.
- [LICENSE](LICENSE) holds the MIT license required in distribution.
- [scripts/check.mjs](scripts/check.mjs) owns native validation, manifest
  invariants, and module smoke.

## Invariants

Keep width overrides on the chat body's custom properties.
Leave renderer layout, typography, theme, and bubble geometry with the renderer.
Keep stylesheet creation inside the owned effect and removal in its cleanup.
The current handle selector is global, and the CSS has no media guard.
Treat those limits as compatibility constraints, not isolation guarantees.
Keep package identity aligned across registration, patch, and manifest.
Keep `@local/fullwidth-conversation` and `"private": true` unchanged so existing
profile registrations stay intact; do not publish this package to npm.
Keep DSH compatibility declared as a bounded `>=lower <upper-0` range in
[package.json](package.json) (aligned across `engines.dsh`,
`peerDependencies["@deepseek-ai/dsh-web-app"]`, and `dsh.compatibility.dsh`),
with no single-version pins, `-0` lower bounds, or alpha targets.
Keep MIT `LICENSE` and `"license": "MIT"` in the distribution allowlist, and
keep runtime, development, optional, and bundled dependencies empty.

## Read for the change

- Before CSS or lifecycle changes, read [Architecture](docs/ARCHITECTURE.md).
  It explains property ownership and selector limits.
- Before setup, validation, or hook changes, read
  [Development](docs/DEVELOPMENT.md).
  It defines the local gates and the limits of module smoke.
- Before dependency, data-access, or distribution changes, read
  [Security](docs/SECURITY.md).
  It defines privacy, package, and release boundaries.

Keep generic hook entrypoints and their library synchronized from the shared
source. Put repository checks in the hook extension directories.
