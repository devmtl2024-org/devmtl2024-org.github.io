# CLAUDE.md: /dev/mtl Conference Website

Production: https://dev-mtl.ca | Bilingual (FR/EN) conference site for /dev/mtl, Montreal.

## Commands

```bash
yarn dev          # Vite dev server
yarn build        # Production build for Cloudflare Static Assets
yarn typecheck    # tsc --noEmit (strict)
yarn lint         # ESLint, zero warnings allowed (--max-warnings=0)
yarn format       # Prettier --write
yarn format-check # Prettier --list-different
yarn test         # Vitest (happy-dom environment)
yarn video        # Promo reel → video/out/ (~25 min; recipe in .claude/skills/promo-video)
yarn signage      # Venue TV slides + room posters (signage/index.html, not on the site) → signage/out/{lobby,affiches}/ (.jpg per slide, 1 muted lobby .mp4, 3 11x17 .pdf)
yarn badges       # Printer files: badges with vCard QR + roll-up → badges/pour-imprimeur-<date>.zip (recipe in badges/README.md; attendee data stays outside the repo)
```

### Event tooling (not part of the site)

Each folder has a README with the recipe for the next edition. None of them is built or deployed.

| Folder / script                          | What it makes                                                                              |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| `video/`                                 | Promo reel from the site's content (`yarn video`)                                          |
| `signage/`                               | Venue TV slides and room posters (`yarn signage`)                                          |
| `badges/`                                | Printer files: badges with vCard QR and roll-up (`yarn badges`), Python + Playwright       |
| `badges/verify.py`                       | Decodes every badge QR and checks the printed names                                        |
| `badges/checkin.py`                      | Reception list of participant tickets, in badge order                                      |
| `talks/`                                 | YouTube video of each talk from its Meet recording (recipe in `.claude/skills/talk-video`) |
| `scripts/export-schedule-to-markdown.js` | `schedule-export-<year>.md` (`yarn export-schedule`)                                       |

**Workers Builds checks branch builds:** `yarn build:ci` runs typecheck → lint → tests → build → Cloudflare deployment dry run.
Pushes to `main` deploy to production; other branches update native Cloudflare Previews
under the same Worker, with a URL in their PR. The GitHub connection and build settings live in
Cloudflare. Account setup, Preview commands, domain cutover, and rollback steps are in README.md
under Cloudflare hosting. Always run `yarn typecheck`
and `yarn lint` before committing.

`yarn format-check` currently flags a dozen pre-existing files. Check that your own files are clean
rather than expecting the whole command to pass.

### QA a content change in the browser

Content changes (speaker, sponsor, schedule) are only really verified by looking at the page. Start the
dev server through the preview tooling, using the `dev` config already in
`.claude/launch.json`, then open the page the change affects:

| Change                   | Page to check                            |
| ------------------------ | ---------------------------------------- |
| Speaker bio, talk, photo | `/speaker/{slug}` and `/speakers/{year}` |
| Talk time or track       | `/schedule`                              |
| Sponsor                  | `/sponsors` and the home page            |

Read the page text and console, screenshot the result, and stop the server when done. Verify it yourself:
don't hand the URL to Nicolas and ask him to look.

## Tech Stack

- **React 18** + **TypeScript** (strict mode) + **Vite 5**
- **Tailwind CSS v3** for styling: no CSS modules, no inline styles (except dynamic backgrounds)
- **Framer Motion** for scroll-triggered animations
- **React Router DOM v7** with `BrowserRouter` (Cloudflare SPA routing)
- **Vitest** + **happy-dom** for testing
- **Yarn 3** (via Corepack): `yarn install --immutable` in CI
- **Husky + lint-staged**: Prettier runs on every commit

## Project Structure

```
src/
  main.tsx              # Router + LanguageProvider
  pages/                # One component per route
  components/           # Feature-organized (Home/, Navbar/, Sponsors/, etc.)
  assets/               # JSON data files + static media
    organizers/          # One JSON per organizer
    speakers-{year}/     # One JSON per speaker
    sponsors/            # One JSON per sponsor
    pauses.ts            # Break timestamps for schedule
    transparency-data.json
  contexts/             # LanguageContext (FR/EN detection + persistence)
  hooks/                # useTranslation(), useSponsors()
  type/                 # TypeScript interfaces (speakers.ts, sponsors.ts, etc.)
  utils/                # loadData.ts (Vite glob-based JSON loader), groupSpeakers.ts
  constants/            # navlinks.ts (centralized bilingual nav definitions)
public/                 # Static assets (images referenced in JSON data)
```

## Key Patterns

### Data loading: no external API

All content is JSON files in `src/assets/`. Loaded via `loadData<T>(folder)` which uses `import.meta.glob`.

Speakers load through `loadSpeakers<T>(year)`, which globs `speakers-*` and filters by year prefix.
**Adding a speaker or a whole new year needs no code change:** drop the JSON in `src/assets/speakers-{year}/`
and it is picked up. `SpeakersPage` reads the year from the route param, and `scripts/export-schedule-to-markdown.js`
does a `readdir` on the folder.

### Internationalization: inline, no library

```tsx
const { t } = useTranslation();
<h2>{t({ fr: "Conférenciers", en: "Speakers" })}</h2>;
```

All translations are inline using `t()`. No separate translation files. Every user-visible string must have both `fr` and `en`.

Language detection: URL `?lang=` → localStorage → browser language → default `"fr"`.

### Image references

JSON data uses paths relative to `public/`: `"image": "speakers-2025/foo.jpg"` → `public/speakers-2025/foo.jpg`.

Rendered as: `src={`${import.meta.env.BASE_URL}${speaker.image}`}`.

SVGs imported as React components via svgr: `import Logo from "../../assets/logo.svg?react"`.

#### Speaker & organizer photos

Square **400×400**, `.jpg` or `.png`. This is the 2026 convention and it is applied consistently: 2024/2025
are a mess (200×200 up to 4418×6627), do not copy them. Filename must match the speaker slug.

Speakers send their photo by email, so it usually lands in `~/Downloads`. Resize and convert in one step:

```bash
sips -s format jpeg -s formatOptions 80 -Z 400 ~/Downloads/photo.png --out public/speakers-2026/hugues-lamy.jpg
```

`speakers-{year}/user.png` is the placeholder for a speaker we have no photo of yet. `hasPhoto()` in
`src/utils/speakerFilters.ts` uses it to keep those out of the home page showcases.

### Speaker URL slugs

Generated at navigation time from the `name` field: lowercase → NFD decomposition (strip accents) → replace spaces with hyphens. Keep this logic consistent between `SpeakersPage.tsx` and `SpeakerPage.tsx`.

### Tailwind colors

- `primary` / `primary-dark` / `primary-light`: navy blue (#01055E)
- `secondary` / `secondary-dark` / `secondary-light`: orange (#ff9b62)

### Feature flags

`ARE_TICKETS_AVAILABLE` in `src/components/BuyTicket/BuyTicket.tsx`: simple boolean constant.

### Nav links

Centralized in `src/constants/navlinks.ts` with bilingual names. Do not hardcode nav labels elsewhere.

## Adding Content

### Speaker (`src/assets/speakers-{year}/{name}.json`)

```json
{
  "name": "Full Name",
  "bio": "Bio or null",
  "position": "Title or null",
  "community": "Montréal Ruby",
  "image": "speakers-2026/photo.jpg",
  "time": "2026-11-27T09:00:00",
  "track": 1,
  "title": "Talk Title",
  "description": "Talk description",
  "github": "username or null",
  "linkedin": "URL or null",
  "website": "URL or null",
  "videoLink": "URL"
}
```

`community` (partner meetup hosting the session) and `videoLink` are optional: omit them rather than
setting `null`. Every other field is required.

Multi-paragraph `bio` and `description` are plain strings with `\n\n` between paragraphs: no markdown.

`hasAnnouncedTalk()` in `src/utils/speakerFilters.ts` keeps a session out of the speakers grid when `name`
is empty, `title` is empty, or `title === "Intro"`. Such entries still show on the schedule: that is how
unannounced slots (keynote, partner meetups) are placeholdered.

### Sponsor (`src/assets/sponsors/{name}.json`)

```json
{
  "name": "Company",
  "logo": "sponsors/logo.png",
  "url": "https://...",
  "isEnabled": true,
  "description": { "fr": "...", "en": "..." },
  "level": "or" | "argent" | "bronze" | "supporter" | "media",
  "joinedAt": "2026-09-28"
}
```

Sponsors display in order of arrival within their tier, so earlier sponsors get the top spot. Set `joinedAt`
to the day the sponsor confirmed: and update it when a past sponsor comes back for a new edition.

### Organizer (`src/assets/organizers/{name}.json`)

```json
{
  "name": "Full Name",
  "image": "organizers/photo.png",
  "github": "username",
  "linkedin": "URL or null",
  "website": "URL or null",
  "role": "Organizer"
}
```

## Routing

| Path              | Page             | Layout              |
| ----------------- | ---------------- | ------------------- |
| `/`               | HomePage         | Own Navbar + Footer |
| `/about`          | AboutPage        | Shared Layout       |
| `/venue`          | VenuePage        | Shared Layout       |
| `/schedule`       | SchedulePage     | Shared Layout       |
| `/speakers/:year` | SpeakersPage     | Shared Layout       |
| `/speaker/:name`  | SpeakerPage      | Shared Layout       |
| `/sponsors`       | SponsorsPage     | Shared Layout       |
| `/transparency`   | TransparencyPage | Shared Layout       |
| `/conduct`        | ConductPage      | Shared Layout       |
| `/scan`           | ScanPage         | Own header, lazy    |

`/scan` is the sponsors' lead scanner: not in `navLinks`, shared with sponsors by URL. It reads the vCard
in the badge QR code and keeps leads in `localStorage` only.

`Layout` uses `<Outlet />` and derives the page title from `navLinks` based on the current path.

## TypeScript

- `@/` path alias maps to `src/`
- Interfaces for domain data in `src/type/`
- Strict mode: `noUnusedLocals`, `noUnusedParameters`
