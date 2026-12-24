# karthikgodugolla.github.io

Source for my portfolio: https://karthikgodugolla.github.io

Plain HTML, one stylesheet and two scripts. There is no build step, framework, tracker or third-party request. Every page still reads with JavaScript turned off.

## Preview it on your computer

```sh
python3 -m http.server 8000
```

Open http://localhost:8000. You can also double-click `index.html`; everything except the 404 page works that way.

## Where things are

| Page | File |
| --- | --- |
| Homepage | `index.html` |
| Maarg | `work/maarg.html` |
| Human vs Agent | `work/human-vs-agent.html` |
| MBTA bus predictions | `work/mbta.html` |
| Search quality note | `notes/search-quality.html` |
| SQL count note | `notes/sql-count.html` |
| RIT research | `research/synthetic-mouse-data.html` |
| Page not found | `404.html` |
| Styles, fonts, social images | `assets/portfolio/` |
| Photo | `assets/portfolio/me/` |
| Every working demo | `assets/portfolio/site.js` |
| Maarg's output guard, in JavaScript | `assets/portfolio/guard.js` |
| The cursor model and its scorer | `assets/portfolio/lab/` |

Older template pages (`elements.html` and the sidebar templates) are kept as they were.

## Edit a project

1. Change the text in the page's file. The homepage has its own short version of each project, so check whether that needs the same change.
2. Each project keeps one colour behind its demo: `blue`, `coral`, `yellow`, `mint` or `lilac` on the project or page.
3. If you change a page title, update `<title>`, the `og:` tags and its image in `assets/portfolio/social/`.
4. For a new page, copy an existing one from the same folder, then add it to `sitemap.xml` and link to it from the homepage.

The Maarg page gives a test count, a date and a commit. Change all three together, after running the tests:

```sh
cd backend && python -m pytest -q
```

## What the demos really run

- **Claims agent.** `guard.js` is a rewrite of Maarg's `backend/app/guard.py`. It gave the same answer as the Python on 20,000 generated replies (December 24, 2026). If the Python changes, change this too and compare them again. The model in the demo is a stand-in that always tries to leak.
- **Moving lines.** The page art is drawn by `site.js` with the same kind of path as the cursor lab. On the first and last screens it also draws the visitor's own mouse path, which fades and is never stored.
- **Cursor lab.** `lab/liveness.js` and the model come from the HumanvsAgent repository, unchanged (MIT). Both scripted cursors were written for this site.
- **Buses.** Invented buses, scored with the -60 to 300 second rule from `metrics.py`.
- **Synthetic data.** Numbers from Table II of version 1 of the preprint.

Nothing a visitor types, draws or clicks is stored or sent.

## Add a résumé

Put a public-safe PDF at `assets/portfolio/Karthik-Godugolla-Resume.pdf`. In `index.html`, add this to the list of links under the introduction:

```html
<li><a href="assets/portfolio/Karthik-Godugolla-Resume.pdf">Résumé (PDF)</a></li>
```

To replace it later, overwrite the file and keep the name.

## Publish

GitHub Pages serves the `main` branch from the root folder. Anything pushed to `main` is live within a few minutes, so try changes on a branch first.

## Roll back

Undo the last commit and push:

```sh
git revert HEAD
git push origin main
```

## Fonts

Mona Sans and JetBrains Mono, both under the SIL Open Font License. The licenses are in `assets/portfolio/fonts/`.
