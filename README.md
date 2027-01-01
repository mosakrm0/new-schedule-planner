# University Schedule Planner (BAU)

A web application for **Balqa Applied University (BAU)** students to build conflict-free course schedules across all university colleges and campuses, featuring a vintage Windows 95 interface, Web Worker constraint solving, weekly calendar visualization, and PNG schedule export.

**Author:** Mosa Akram ([LinkedIn](https://www.linkedin.com/in/mosakrm/))
**Live-Demo:** https://bau-scheduler0.web.app/

---

## Technology Stack
- **Backend:** Node.js + Express 5 (`helmet`, `express-rate-limit`, `compression`, `dotenv`, `json5`)
- **Frontend:** Vanilla HTML/CSS/JS + Web Workers + `PapaParse` + `html2canvas`
- **Data Source:** Balqa Applied University RMI endpoints (12 campuses/colleges × 2 degree levels)
- **Storage:** CSV datasets in `public/data/*.csv` + `public/data/metadata.json`
- **Deployment:** Multi-stage `node:22-alpine` Docker image

---

## Project Structure
```text
├── server.js                 # Express static server, CSP/security headers, & API routes
├── lib/
│   ├── config.js             # Env allowlist, server endpoints, degrees, & scraper constants
│   ├── metadata.js           # Atomic metadata.json read/write & in-memory cache
│   ├── scraper.js            # RMI scraper, concurrency queue, & freshness scheduler
│   └── scraper-utils.js      # Safe JSON/JSON5 parsing, HTML cleanup, row merging, & scrape guards
├── public/
│   ├── index.html            # RTL Arabic UI with vintage Windows 95 chrome
│   ├── styles.css            # Windows 95 beveled theme preserving BAU green & cream palette
│   ├── schedule-core.js      # Shared slot parser, conflict detector, scorer, & Top-K solver
│   ├── worker.js             # Web Worker entrypoint delegating to schedule-core.js
│   ├── js/                   # Modular UI: main.js, state.js, utils.js, results.js, calendar.js, bookmarks.js, sections-modal.js, export.js
│   ├── data/                 # Scraped <server>_<degree>.csv files & metadata.json
│   └── images/               # University logo and background texture
├── tests/
│   ├── scraper-utils.test.js # Unit tests for scraper utilities
│   ├── schedule-core.test.js # Unit tests for schedule solver & conflict detection
│   ├── worker.test.js        # Unit tests for Web Worker scheduling protocol
│   ├── csv-invariants.test.js # Invariant checks across bundled CSV datasets
│   └── server.test.js        # HTTP route, rate-limit, & scraper resilience tests
├── Dockerfile                # Multi-stage Alpine production image
└── package.json
```

---

## Key Features
1. **Multi-Campus & Degree Support:** Covers 12 BAU servers (`center`, `fet`, `irbid`, `huson`, `ajloun`, `alia`, `amman`, `karak`, `maan`, `shoubak`, `aqaba`, `zarqa`) across Bachelor's (`3`) and Intermediate Diploma (`2`), with dynamic sub-college filtering for `center` and automatic disabling of unavailable degree files.
2. **True Top-100 Backtracking Solver:** Runs off the main thread in `worker.js` using `ScheduleCore.solveSchedules()`, retaining the best 100 schedules by the selected scoring strategy instead of stopping at the first 100 DFS hits.
3. **Smart Preferences & Filtering:**
   - Sort modes: Balanced, Fewest Days, Least Breaks, Morning, Afternoon
   - **Open Sections Only** toggle (excludes `مغلقة` sections while still allowing inspection when disabled)
   - **Day Exclusion** toggles (`الأحد`–`السبت`)
4. **Conflict Diagnostics:** Reports filter-excluded courses, direct pairwise conflicts, and 3-way multi-course conflicts.
5. **Calendar & Export:** Toggleable 8:00 AM–8:00 PM weekly calendar grid and clean `html2canvas` PNG export.

---

## Running Locally & Testing

### Environment Variables (`.env`)
```env
PORT=3000
TRUST_PROXY=false
DATA_DIR=
ENABLE_HSTS_UPGRADE=false
DISABLE_SCRAPER=false
```

- `TRUST_PROXY`: Set to `true` (or hop count like `1`) when running behind a reverse proxy (Nginx, Cloudflare, Docker ingress) so `express-rate-limit` tracks client IPs rather than the proxy IP.
- `ENABLE_HSTS_UPGRADE`: Set to `true` in HTTPS production to emit HSTS (`Strict-Transport-Security`) and CSP `upgrade-insecure-requests`.
- `DATA_DIR`: Optional directory for scraped CSVs and `metadata.json` (recommended when running in Docker).

### Commands
```bash
npm install
npm test     # Runs node --test tests/*.test.js
npm start    # Starts Express server on PORT (default 3000)
```

### Docker
```bash
docker build -t bau-schedule-planner .
docker run -p 3000:3000 -v bau-data:/data -e DATA_DIR=/data bau-schedule-planner
```

If bind-mounting a root-owned host directory to `DATA_DIR`, pass `--user 0` so the entrypoint can create/seed/chown the directory and then drop privileges to `appuser`:
```bash
docker run --user 0 -p 3000:3000 -v /path/to/host/data:/data -e DATA_DIR=/data bau-schedule-planner
```
