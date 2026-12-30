# The Website

This folder builds <https://intentflow.ing>: the website at `/` and the documentation at `/docs/`. All of
it is static and served by GitHub Pages. The coffee shop is not part of it: it needs its API, and runs on a
developer's own computer, with `make start`.

| Command             | What it does                                                                      |
| ------------------- | --------------------------------------------------------------------------------- |
| `make start-site`   | Serves the website and the documentation on <http://localhost:4103> while you edit |
| `make build-site`   | Builds the whole site into `site/dist`, exactly what is deployed, and checks it    |
| `make test-site`    | Opens `site/dist` in Chromium: the home page and the docs                          |
| `make preview-site` | Serves `site/dist` on the same port, as it will be deployed                       |
| `make check-docs`   | Checks the code samples, links and `make` commands in the docs and READMEs        |
| `make stop`         | Stops the server that `make start-site` or `make preview-site` started            |

`SITE_PORT` in `.env` changes the port. `make test-site` leaves pictures of the pages in `site/test-results`,
which Git ignores.

## Where Things Are

- `index.md` is the home page; its styles are in `.vitepress/theme/home.css`.
- The colors and the type of the whole site are in `.vitepress/theme/style.css`, for light and dark mode. The colors
  of code are in `.vitepress/code-theme.ts`. The fonts come from npm packages, so no page asks another host for them.
- The mark is in `public/`: `mark-on-lime.svg` stands in the navigation in light mode and `mark-on-ink.svg` in dark mode.
  `icon.svg`, the icon of the browser's tab, is a lime tile with the mark without its button, which would be too small
  to see there.
- `public/promo.mp4` is the film on the home page and `public/promo-poster.webp` the picture that stands there until
  someone plays it. Both are made outside this repo, so a new cut replaces the two files.
- The documentation is the Markdown in `docs/` at the root of the repo. `docs/README.md` becomes
  `/docs/`, and `docs/concepts/flows.md` becomes `/docs/concepts/flows`.
- A page's description, for search engines and link previews, is the start of its first paragraph. To write
  another one, put `description:` in the frontmatter of the page.
- `public/preview.png` is the picture of a link preview. `scripts/draw-preview-image.ts`
  draws it: `inf/bin/run pnpm --filter @intentflow/site run draw:preview-image`.
- `.vitepress/sidebar.ts` makes the sidebar from the folders in `docs/` and the first heading of each
  page. A new page appears by itself, after the ones whose order is set there. Run
  `make start-site` again to see a new page in the sidebar, and `make preview-site` again after a build.

Links between pages are ordinary relative links to `.md` files, so they also work on GitHub. The site
turns a link to a file outside `docs/` into one to GitHub. Mermaid diagrams are not drawn on the site.

## Code Samples

`make check-docs` type-checks every `ts` and `tsx` sample against the source of the packages. It reads
`README.md`, `docs/`, the README of each package and example, this file, and the home page. To check
only some of them, name a part of the path: `make check-docs document=docs/guides`.

Each sample is a module of its own. What follows the language after the three backticks changes that:

| After the backticks         | Meaning                                                                            |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `ts`                        | A module of its own                                                                |
| `ts continue`               | Added to the end of the sample before it, so it must not import a name again       |
| `ts [flow.ts]`              | The file `flow.ts`, which other samples in the document can import as `./flow.ts`  |
| `ts continue [flow.ts]`     | Added to the end of `flow.ts`                                                      |
| `ts ignore`                 | Not checked. At most a fifth of all samples may be                                 |

`tsx` works the same way. In a VitePress `::: code-group`, the name in brackets is also the tab. Anywhere else no reader
sees it, so the text of the document has to name the file too, in backticks, and the check reports one that it does not.

A sample often leaves out what the reader does not need. Put that in an HTML comment, which neither
GitHub nor the site shows:

```md
<!-- sample setup
import { defineHydrator } from '@intentflow/core/runtime'
declare function findOrder(id: string): Promise<{ id: string }>
-->
```

The code goes in front of the next sample. The other comment makes a file that samples can import:

```md
<!-- sample file flows.ts
export { placeOrderFlow } from 'repo/examples/coffee-shop/flows/order/place/definition.ts'
-->
```

`repo/` stands for the root of this repo and works only in these checks, so never show it to a reader.
Without code in it, `<!-- sample file flows.ts -->` names the sample that follows, like the brackets.

A sample can import the `@intentflow/*` packages and everything else in `site/package.json`.

## Deploying

`.github/workflows/ci.yml` runs all checks and builds the site, for pull requests as well. On `main` it then
deploys the `site/dist` that passed. It can also be started by hand on `main` from the Actions tab.
`make build-site` fails on a dead link or anchor, on a page without a description or
picture for link previews, and on a link to the domain without HTTPS.

Four things have to be set up once, by the owner of the repo and of the domain, in this order. GitHub has to
know the domain before the DNS records point to it. Otherwise somebody else could publish a site of theirs
under the domain.

### 1. Verify the Domain

In the settings of the GitHub account `oojacoboo` (not of the repo), under **Pages**, choose **Add a domain**
and enter `intentflow.ing`. GitHub shows a `TXT` record for the name `_github-pages-challenge-oojacoboo`. Add it
at the registrar of the domain, wait until it can be looked up, and choose **Verify**. Leave the record there:
as long as it exists, only this account can use the domain on GitHub Pages.

### 2. GitHub Pages

In the settings of the repo, under **Pages**:

1. Set the source to **GitHub Actions**. Until then the deploy job fails.
2. Enter `intentflow.ing` as the custom domain. The `CNAME` file in the build does not do this.

Do both before the first push to `main`. After a push that came too early, run the CI workflow by hand.

### 3. DNS

At the registrar of `intentflow.ing`:

| Type    | Name  | Value                                                                                          |
| ------- | ----- | ---------------------------------------------------------------------------------------------- |
| `A`     | `@`   | `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`                     |
| `AAAA`  | `@`   | `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`     |
| `CNAME` | `www` | `oojacoboo.github.io`                                                                          |

Each address is a record of its own. Remove other `A` and `AAAA` records for `@`, and have no record for `*`:
it would let others use your subdomains, even with a verified domain.

### 4. HTTPS

When GitHub has issued the certificate, turn on **Enforce HTTPS** in the settings of the repo, under **Pages**.

The whole `.ing` domain is HTTPS only: browsers refuse to open a site in it over plain HTTP. Until the
certificate is there, the site does not open at all, which can take up to a day after the DNS change.
