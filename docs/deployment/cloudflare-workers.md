# Cloudflare Workers deployment

GisneyLand is a Jekyll static site. The intended hosting target is **Cloudflare Workers
with Workers Static Assets**, with GitHub as source control and Cloudflare Workers
Builds as the deployment pipeline.

## Build

Workers Builds uses the Cloudflare build image (Ruby and Node.js are available).
The `.ruby-version` file pins Ruby 3.3 to match the GitHub Actions build. This is
important because the site includes legacy Chinese-named image files; Jekyll 4.3.4
on Ruby 3.4.11 fails while decoding some of those filesystem paths. Keep the
Cloudflare and GitHub build runtimes aligned until that compatibility issue is
resolved independently.

The repository lockfile was generated with Bundler 4.0.21, so install that exact
Bundler version before installing gems:

```sh
gem install bundler -v 4.0.21 --no-document
bundle _4.0.21_ install --jobs 4 --retry 3
bundle _4.0.21_ exec jekyll build
```

The output directory is `_site/`. The `package.json` name is intentionally
`gisneyland-github-io`, matching the existing Cloudflare Worker.

## Deploy and preview commands

The Cloudflare CLI is pinned to avoid unreviewed CLI changes:

- Production: `npx --yes cf@1.4.0 deploy ./_site`
- Pull-request preview: `npx --yes cf@1.4.0 previews deploy ./_site`

The preview command must be configured only in Workers Builds' Preview settings.
Production deployment must use the production command and the `main` branch only.
Do not run a production deploy as part of PR validation.

## Current migration safety

- The existing public site and GitHub Pages configuration remain untouched during
  preview validation.
- Do not attach a production custom domain or change DNS until the Worker preview
  has passed the acceptance checks and a cutover has been explicitly approved.
- Keep the Jekyll `url` value unchanged until the canonical domain is confirmed;
  this avoids prematurely changing canonical URLs, feeds, and sitemap output.

## Future domain and redirect work

Before configuring `gisneyland.org`, verify that the domain is registered to the
site owner and that its Cloudflare zone is active. Decide the canonical hostname
(apex or `www`) and the redirect source/target first. Redirect rules should preserve the request path and query string and use a permanent redirect only after the
canonical destination is confirmed. Keep DNS and custom-domain changes separate
from the Worker preview acceptance work.

## Rollback

Before cutover, the current production website remains the fallback. During cutover,
retain the prior DNS/hosting configuration and document the exact records and
redirect rules changed. Roll back by restoring the prior DNS routing and removing
the Worker custom-domain attachment only after confirming traffic has returned.
