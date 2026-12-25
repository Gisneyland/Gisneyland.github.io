# Cloudflare Workers deployment

GisneyLand is a Jekyll static site. The intended hosting target is **Cloudflare Workers
with Workers Static Assets**, with GitHub as source control and Cloudflare Workers
Builds as the deployment pipeline.

## Build

Workers Builds uses the Cloudflare build image (Ruby and Node.js are available).
GitHub Actions pins Ruby 3.3 for CI. Cloudflare Workers Builds uses its default Ruby 3.4.11
runtime; do not add a `.ruby-version` pin, because forcing a different Ruby version
causes an unnecessary toolchain installation on every Preview build.
The site contains legacy Chinese-named image files, so Workers Builds sets `LANG`
and `LC_ALL` to `C.UTF-8` and checks `Encoding.find("filesystem")` before Jekyll
runs. This prevents Jekyll 4.3.4 from trying to transcode UTF-8 filename bytes
from `ASCII-8BIT`.

The repository lockfile was generated with Bundler 4.0.21. Workers Builds installs
the locked gems automatically; the build command then invokes that exact Bundler:

```sh
bundle _4.0.21_ exec jekyll build
```

The output directory is `_site/`.

## Deploy and preview commands

The Cloudflare CLI is pinned to avoid unreviewed CLI changes:

- Production: `npx --yes cf@1.4.0 deploy ./_site`
- Pull-request preview: `npx --yes cf@1.4.0 previews deploy ./_site`

The preview command must be configured only in Workers Builds' Preview settings.
Production deployment must use the production command and the `main` branch only.
Do not run a production deploy as part of PR validation.

## Preview-only custom 404

`cloudflare.config.ts` sets `worker.assets.notFoundHandling` to `404-page` only
when the CLI evaluates the configuration for a Preview (`isPreview === true`).
For non-Preview execution it remains `none`, so this change does not opt the
production deployment into the custom 404 behavior. The Preview build installs
its pinned `cf@1.4.0` package before running the safe Jekyll build, allowing the
CLI to resolve `cf/config` when it deploys the prebuilt `_site/` directory.

The repository's existing `404.html` is the branded Traditional Chinese page and
retains its `noindex` and `sitemap: false` front matter. Acceptance requires a
missing path to return HTTP 404 and render that page on the actual PR Preview URL;
configuration and CI passing alone are not sufficient.

## Current migration safety

- The existing public site and GitHub Pages configuration remain untouched during
  preview validation.
- Do not attach a production custom domain or change DNS until the Worker preview
  has passed the acceptance checks and a cutover has been explicitly approved.
- Keep the Jekyll `url` value unchanged until the canonical domain is confirmed;
  this avoids prematurely changing canonical URLs, feeds, and sitemap output.
- Cloudflare Workers Builds main auto-deployment is disabled during this parallel
  Preview-only validation period.

## Future domain and redirect work

Before configuring `gisneyland.org`, verify that the domain is registered to the
site owner and that its Cloudflare zone is active. Decide the canonical hostname
(apex or `www`) and the redirect source/target first. Redirect rules should preserve
the request path and query string and use a permanent redirect only after the
canonical destination is confirmed. Keep DNS and custom-domain changes separate
from the Worker preview acceptance work.

## Rollback

Before cutover, the current production website remains the fallback. During cutover,
retain the prior DNS/hosting configuration and document the exact records and
redirect rules changed. Roll back by restoring the prior DNS routing and removing
the Worker custom-domain attachment only after confirming traffic has returned.
