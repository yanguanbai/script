# History Insights

[简体中文](README.md)

History Insights is a local viewing-history dashboard. It turns an exported backup into daily activity, viewing-time, keyword, content-type, creator, and most-watched views. Analysis runs in a browser Web Worker; no account, API key, or analytics service is required.

## Run locally

Requires Node.js 18 or later. You do not need to run `npm install`.

1. Open a terminal at the repository root.
**Install the release (no terminal, no Node)** : grab `HistoryInsights-Setup.exe` from [Releases](https://github.com/yanguanbai/script/releases/latest) (or the `-portable.zip` on the same page if you prefer no installer) and double-click it; it installs into the location you pick, adds a Start-menu and desktop shortcut, registers a normal uninstall entry, and ships a portable Node so image / PDF export works out of the box. Windows SmartScreen may warn because the build is unsigned - choose *More info -> Run anyway*.

**You choose where it goes**: the first install opens a folder picker pre-filled with `%LOCALAPPDATA%\Programs\HistoryInsights` - confirm it, or pick any parent folder (say `D:\Apps`) and it creates a `HistoryInsights` subfolder inside, so nothing is scattered into the folder you picked; cancelling writes nothing. Later upgrades reuse that location without asking again. Scripted installs can pass the full path: `-Dir "D:\Apps\HistoryInsights"`.

The installed shortcut launches the local server first (silently, in the background), then opens `http://127.0.0.1:4173`. That is deliberate: *read newest backup*, *choose backup folder*, *export image* and *print / PDF* all need the local service. If you open `app\report.html` directly instead, those controls are disabled with a note - it is the offline single-file build.

**Upgrading** is just installing again. The installer stops any service still listening on port 4173, rebuilds the whole `app` directory (so stale files from older versions are gone) and updates `version.txt` plus the version shown in *Settings → Apps*. Your own backup folder setting in `%APPDATA%\HistoryInsights\config.json` is left untouched.

**Update check**: a moment after the page opens it asks GitHub once whether a newer release exists and, if so, shows a bar at the top with a *Download installer* link. No network, a blocked GitHub, or a timeout simply means the bar never appears and nothing else changes. The **Check for updates** button in the top bar runs the same check on demand, and *Later* silences that one version until a newer one ships. This only notifies; it never replaces files on its own.

**Run from the repository**

2. Double-click `一键看报告.cmd` in this folder: it starts the server, locates the newest backup, and opens the page with it loaded. To do it by hand, run `node tools/history-insights/server.mjs` instead and click the `读最新备份` button.
3. Open the local address printed by the server (default: `http://127.0.0.1:4173`).
4. Select a viewing-history JSON backup or CSV export. The page analyzes all time after import; adjust the date range as needed.

You can also drop a file onto the import area. Date controls include **All**, **Last 30 days**, **Last 7 days**, and custom start/end dates. The page ships two independent design languages (paper / space); see the sample gallery at [docs/展示.md](docs/展示.md).

**Choosing where backups live**: *choose backup folder* opens the ordinary Windows folder dialog - address bar, paste a path - and starts in the folder holding your current backup. The picked path is saved to `%APPDATA%\HistoryInsights\config.json` and takes priority over the default locations, so no backup needs to sit in a fixed drive and no path lives in the code.

**When several backups are found**: an extra *本机备份 N* button shows up in the import area (N is the total count). It expands into a checklist, one row per backup with its modified date, size and folder, and the header lists which folders were scanned. Only the newest is ticked by default; tick several and press *载入勾选的* to merge them (records are de-duplicated per video), or tick none and read nothing. After an import or after switching folders the list re-scans itself and ticks the backups already on screen - no page reload. Clicking the *本机文件* tag next to the file name opens the same list.

The scan descends into subfolders (three levels), so backups filed under `Downloads\bilibili-history\` or `Downloads\2026-11\` are still found; `node_modules` and dot-directories are skipped.

**Where it looks for backups**: until you pick a folder yourself, *read newest backup* scans `HISTORY_DIR`, `Downloads`, `Desktop`, `Documents`, the OneDrive copies of the last two, **and the download folder your browser is configured to use** - it reads `download.default_directory` from the `Preferences` file of Chrome / Edge / Brave / Vivaldi / Chromium / 360Chrome profiles, and `browser.download.dir` from each Firefox profile's `prefs.js`. So a backup that landed in your browser's usual download folder (even on another drive) is found without any setup. Those preference files are only read, never written, and nothing leaves the machine. In browser folders only strictly named `bvh_history_backup*.json` files are accepted, so unrelated JSON there is not mistaken for a backup.

**Export image** and **Print / PDF** never re-layout the current page: the page posts the raw backup to the local server, which launches a separate clean Chrome (temporary profile, no extensions), renders it, and returns a PNG or PDF. The page therefore never jumps, extension overlays never appear in the output, and a dark theme exports as a dark PDF.

## Dashboard

- **Overview**: distinct video/episode entries, cumulative watches for included records, snapshots in range, and named creators. The four mini charts show daily distinct videos with snapshots, video watch-count distribution, daily snapshot trend, and daily distinct creators with snapshots.
- **Viewing trend**: daily or monthly snapshot counts.
- **Viewing times**: weekday-by-hour heatmap based on snapshot timestamps, not watch duration.
- **Six-domain preference radar**: six fixed axes (Music, Games, Knowledge, Tech, Media & Anime, Life & Entertainment) measured in cumulative watches, so time ranges stay comparable; the panel badge shows classifier coverage.
- **Domain share donut**: video entries per domain (classified entries only), with the panel badge showing coverage and the unclassified count. The centre label is fixed and never covered by a tooltip.
- **Keyword nebula**: the top ten terms, with a continuously scaled font size driven by cumulative watches and the entry count inside each bubble. Selecting a term filters the video list; selecting it again clears the filter.
- **Series you follow**: anime, donghua, drama series, films, and documentaries are rolled up per collection name, and the number on the right is the whole work's cumulative watch count (all episodes added together), not a single episode. Cards read "4 / 18 episodes watched" or "63 videos from this collection". Selecting a card limits the video list to that work; selecting it again clears it, and it stacks with the keyword filter. Season records have no uploader, so the collection name fills the creator field instead of a wall of "Unfilled".
- **Record highlights**: day with most snapshots, video with the highest cumulative count in the backup, and earliest identifiable snapshot. Missing source data is shown as unavailable.
- **Creators and videos**: creators ranked by cumulative watches of their associated videos, with a "repeat viewers" (count ≥ 2) ratio. Video entries show title, ID, creator, domain, keywords, progress, snapshot count, and expandable snapshot details. A Bilibili page opens only when its title is clicked.

## Data semantics

Date filtering uses timestamps from snapshots. Cumulative watches come from each video's cumulative backup field. After filtering, this is still the historical cumulative sum for included videos, not the number of plays during that period. Snapshots cannot reveal actual watch duration. The creator repeat ratio uses named distinct video records as its denominator and records with cumulative count above one as its numerator; it is not a count of user-level play events.

The parser supports `bvh-history-backup` v2, top-level arrays, and common JSON collections named `records`, `items`, `history`, or `data`, plus CSV files. Collection parts are expanded; duplicate video keys are merged, retaining the larger cumulative count and deduplicating snapshots by timestamp, position, source, and progress. All-time analysis includes records without a recognized timestamp; date-limited analysis excludes undated records.

Collection parts inherit their collection's media type (an anime episode is not counted as an ordinary video), and a part without an uploader takes the collection name as its creator. *Series you follow* only keeps serial types (anime, donghua, drama, film, documentary, variety, animation, kids, screen) plus collections holding at least two videos, so episodes roll up into the whole work while a single video never invents a series.

Chinese keywords are produced locally by the `segmentit` tokenizer, keeping nouns, verbs, adjectives, place names, and Latin words while dropping pronouns, particles, adverbs, conjunctions, and numerals, then layered with a bundled topic list and a stop-word filter. Content domains come from a fixed vocabulary in `content-domains.mjs`, scored by matched terms and term length; zero-score records are counted as "Unclassified" and the coverage ratio is shown on the radar badge. Both are rule-based counts, not AI semantic analysis.

Version 2.1 adds two levels of platform facts ahead of the text score. The order is: platform tags, then the specific publishing category, then title, media type and author profile, and finally broad categories as a fallback. The category is chosen by the uploader and agrees with title-based classification less than a third of the time in practice, so it only serves as a fallback. Tags are annotated by the uploader per video and are both more available and more precise than categories, so they lead the chain with double term weight and a 10% margin. Both levels are read from `data/tag-cache.json` (BV to tag list) and `data/region-cache.json` (BV to category id), produced by the userscript's "fill tags and categories" step; `platform-meta.json` next to them or at the repository root (`{ "BV": { "tags": [...], "tid": 183 } }`) is the same facts exported by the userscript. Caches are read first and the exported table last, so the newer export wins on conflict, and a missing source simply drops back to text-only classification. The installed build also reads the same file names under `%APPDATA%\HistoryInsights\data` and loads them last: that copy is not part of the release package and survives an overwrite install, so watched BV ids never ship with the package and tags are not lost on upgrade. The standalone build has no server, so the merged maps are embedded as `window.__BVH_META__` at build time and the build log prints the embedded counts, which means a double-clicked offline page gets tags and categories too. Hovering the coverage badge shows the entry count per source; coverage is the share of classified entries, not the per-record reliability.

## Layout and compatibility

The page ships two separate design languages rather than one palette with the glow removed: **space** is black + aurora glow + glass panels + neon accents, while **paper** is a frosted-glass scheme: cool-white base, 78% white glass cards with blur and soft diffuse shadows, the same accent hues as dark recalibrated for a white ground, with KPI figures, buttons, keyword bubbles and donut colours all following that one palette. `<html data-theme>` holds the user's choice and `<html data-palette>` holds the palette actually in effect (`space` / `paper`), resolved from `prefers-color-scheme` in system mode.

The page uses a 12-column grid: trend and heatmap each take a full row, radar / donut / nebula are 4:4:4, creators and records are 5:7, two columns below 1024px, a single column below 860px, and tighter type below 560px. Charts listen to both window and container size, so resizing or zooming does not clip content.

Heatmap colours are bucketed by quantiles (zero, median, 75th, 90th, 95th) instead of a linear ramp: when snapshots cluster in a few slots, a linear scale flattens every non-peak cell into one colour.

Printing follows the current theme and disables every entrance animation (otherwise panels carrying the `rise` animation stay at `opacity: 0` and print as blank pages). The print layout fixes a 700px text column with charts redrawn at 660px, and `print-color-adjust: exact` keeps backgrounds without asking the user to tick "Background graphics" in the print dialog. A dark theme therefore prints as dark, not as an inverted white page.

## Privacy and dependencies

JSON/CSV files are read and analyzed by a local Web Worker and are not sent to a server. The page, Apache ECharts 5.5.0, and the `segmentit` 2.0.3 tokenizer are bundled in the repository, so no CDN is needed; the Apache-2.0 and MIT license texts are in `vendor/echarts.LICENSE` and `vendor/segmentit.LICENSE`. The local server binds to `127.0.0.1`. A Bilibili video link is contacted only after the user clicks it.

The only outbound request the program ever makes is the update check: one anonymous HTTPS GET to `api.github.com` for the latest release of `yanguanbai/script`, carrying nothing but a `User-Agent` — no history, paths, or device identifiers. The result is cached for six hours in `%APPDATA%\HistoryInsights\update-cache.json` (ten minutes after a failure). Nothing else goes online.

Imported history is not stored after the page is closed. The theme choice is saved in the browser's `localStorage`.

## File responsibilities

- `index.html` and `observatory.css`: dashboard structure and themes.
- `app.js`: charts, filters, video details, and page interactions.
- `worker.js`: local file reading and background normalization/analysis.
- `analytics.mjs`: field aliases, deduplication, tokenization, keywords, and metric semantics.
- `content-domains.mjs`: the six-domain vocabulary and scoring function.
- `meta-source.mjs`: merges the platform tag and category sources, shared by `/tag-cache`, `/region-cache`, and the standalone build's embedded maps.
- `server.mjs`: local static files, reading local backups, PNG/PDF export, and the update check.
- `version.mjs`: the single source of the version number, read by the dashboard and by the packaging script.
- `vendor/`: offline ECharts and segmentit builds with their licenses.
