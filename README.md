# Full-Width Conversation

Removes the readable-width cap on the Web conversation so the transcript and
composer span the whole conversation pane. Width overrides target the chat body.
The stylesheet also hides all width handles on the page. It has no screen-width
condition, so these rules are not desktop-only.

## Behavior

| Surface            | Before                                           | After                                                   |
| ------------------ | ------------------------------------------------ | ------------------------------------------------------- |
| Transcript column  | `min(64% of pane, 880px)` (`920px` on `0.2.2`)   | pane width minus a 32px gutter                          |
| Composer card      | transcript width + 32px, capped                  | pane width minus the composer's own 16px side clearance |
| Width drag handles | resized the capped column                        | hidden, because the column is no longer capped          |

Only two width custom properties are overridden. Theme, typography, spacing, and
message-bubble geometry stay owned by the conversation renderer.

## Compatibility

| Requirement | Declared value |
| --- | --- |
| DSH range (`engines.dsh`, `dsh.compatibility.dsh`) | `>=0.2.2-rc.1 <0.3.0-0 \|\| >=0.3.0-rc.1 <0.4.0-0` |
| Verified DSH releases (`dsh.compatibility.dshReleases`) | `0.2.2-rc.5`, `0.3.0-rc.4` (`compatible`) |
| Target profiles (`dsh.compatibility.profiles`) | `web`, `desktop` |
| Peer dependency | `@deepseek-ai/dsh-web-app` (`>=0.2.2-rc.1 <0.3.0-0 \|\| >=0.3.0-rc.1 <0.4.0-0`) |
| Node.js runtime (`engines.node`) | `>=22.19.0` |

The ceilings `<0.3.0-0` and `<0.4.0-0` exclude the next minor line's
prereleases because DSH evaluates `engines.dsh` with prereleases enabled. Each
supported release tuple (`0.2.2`, `0.3.0`) carries its own `-rc.1` lower bound
so strict npm peer resolution matches its release candidates.

## Files

| File | Purpose |
| --- | --- |
| [client.js](client.js) | Client module that inserts the width override stylesheet |
| [index.js](index.js) | Host half; required by the Loader, no Host behavior |
| [cordis.patch.yml](cordis.patch.yml) | Inserts the plugin row into the profile patch |
| [Locales](locale/) | Plugin-manager title and description |
| [LICENSE](LICENSE) | MIT license terms |

## Install from source

This package keeps `@local/fullwidth-conversation` and `"private": true` so
existing profile registrations stay intact, and is installed directly from a
local checkout rather than npm.

Clone the repository and link it into the `web` profile:

```sh
git clone https://github.com/sagmans/dsh-fullwidth-conversation.git
dsh plugin --profile web add "link:$(pwd)/dsh-fullwidth-conversation"
```

For Desktop, the npm `@deepseek-ai/dsh` CLI rejects `--profile desktop` because
DeepSeek Harness Desktop owns its Electron profile. Install the checkout
directory through Desktop's **Plugins** UI, or open Desktop once to initialize
its profile, quit it completely, and link the checkout with Desktop's bundled
`dsh` command:

```sh
dsh plugin --profile desktop add "link:$(pwd)/dsh-fullwidth-conversation"
```

Keep the checkout in place: a local `link:` installation points directly to that
source directory.

## Development

For source changes, read
[Development](https://github.com/sagmans/dsh-fullwidth-conversation/blob/main/docs/DEVELOPMENT.md)
for setup, hooks, validation, and live verification limits.

## License

Licensed under the [MIT License](LICENSE).
