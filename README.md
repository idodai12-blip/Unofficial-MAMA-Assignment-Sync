# MAMA Assignment Sync (unofficial)

Chrome extension that syncs MAMA (Moodle) assignments and quizzes into Google Tasks and Google Calendar, with one-click Google sign-in.

> This is an independent student project. It is not affiliated with, endorsed by, or supported by the college or the MAMA team.

## Demo

| Tasks created by the extension | Task details | Extension popup |
| --- | --- | --- |
| ![Google Tasks list with synced assignments](docs/screenshots/tasks-list.png) | ![A synced task with its due time, description and link](docs/screenshots/task-detail.png) | ![Extension popup with account, sync, settings and history](docs/screenshots/extension-popup.png) |

- **Tasks list:** each assignment becomes a Google Task named `[Course] Assignment title`, due on the deadline date.
- **Task details:** the task notes hold the exact due time, the assignment description, and a link to open or submit it on MAMA.
- **Popup:** connect or disconnect Google, run a sync now, turn on auto-sync and quiz sync, and see recent sync history.

## Purpose

MAMA lists deadlines on its own dashboard, but that is one more place to check. I wanted every assignment to show up in the tools I already use for planning, without copying anything by hand. The extension reads the dashboard you are already signed in to and keeps Google Tasks and Google Calendar in step with it.

## Tech Stack

- **Language and platform:** TypeScript, Chrome Extension Manifest V3 (service worker, content script, popup)
- **APIs:** Google Tasks REST API, Google Calendar REST API, Moodle AJAX web service (`core_calendar_get_calendar_event_by_id`)
- **Auth:** `chrome.identity` OAuth 2.0 (no backend, no stored passwords)
- **Build:** Vite (two builds: background + popup as ES modules, content script as a single bundle)
- **Testing:** Vitest with jsdom

## How It Works

```
 MAMA dashboard (/my/)                      Chrome extension                         Google
┌───────────────────────┐   DOM    ┌──────────────────────────────┐
│ Calendar block        │ ───────▶ │ Content script               │
│ Timeline block        │          │  parser   → raw events       │
└───────────────────────┘          │  enricher → description,     │
            ▲                      │             exact time,      │
            │ Moodle AJAX (session)│             course name      │
            └───────────────────── │                              │
                                   └──────────────┬───────────────┘
                                                  │ chrome.runtime message
                                   ┌──────────────▼───────────────┐   REST   ┌──────────────────┐
                                   │ Background service worker    │ ───────▶ │ Google Tasks     │
                                   │  auth (chrome.identity)      │          │ Google Calendar  │
                                   │  syncEngine (create/update/  │          └──────────────────┘
                                   │             skip per item)   │
                                   └──────────────▲───────────────┘
                                                  │ settings, history
                                   ┌──────────────┴───────────────┐
                                   │ Popup UI                     │
                                   └──────────────────────────────┘
```

1. When you open the MAMA dashboard, the content script reads the calendar and timeline blocks and collects assignment (and optionally quiz) events.
2. For each event it calls Moodle's own AJAX endpoint with the page's session key to get the full description, exact due time, and course name.
3. The cleaned list goes to the background service worker, which gets a Google token through `chrome.identity` and syncs each item to Tasks and Calendar.
4. The result appears as a toast on the page, a badge on the extension icon, and an entry in the popup's sync history.

## Key Features

- Syncs MAMA assignments to Google Tasks and Google Calendar.
- Optional quiz sync: include quiz closing dates as well as assignments.
- "Sync now" button for a manual sync.
- Optional auto-sync whenever you open the MAMA dashboard.
- Sync history showing when each sync ran, whether it was manual or automatic, and what was created or updated.
- Connect and disconnect your Google account from the popup.
- Each task includes the due time, the assignment description, and a direct link to open or submit it.
- Adjustable calendar event length (30 minutes by default).
- Re-running a sync does not create duplicates, and tasks you already marked complete stay complete.

## Getting Started

### For students

The extension is not on the Chrome Web Store yet. See [Google sign-in status](#google-sign-in-status) below before trying to connect.

### For developers

Requirements: Node.js, Chrome, and a Google Cloud project.

```bash
git clone https://github.com/idodai12-blip/Unofficial-MAMA-Assignment-Sync.git
cd Unofficial-MAMA-Assignment-Sync
npm install
npm run build
```

Then load it in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the `dist/` folder.
3. Copy the extension ID that Chrome shows.

Set up Google OAuth:

1. In Google Cloud Console, enable the **Google Tasks API** and **Google Calendar API**.
2. Create an OAuth client of type **Chrome Extension** and paste in the extension ID from step 3.
3. Put the client ID in `public/manifest.json` under `oauth2.client_id`, then run `npm run build` again and reload the extension.

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run dev` | Rebuilds on file changes |
| `npm test` | Runs the Vitest suite |
| `npm run typecheck` | Runs `tsc --noEmit` |

### Google sign-in status

The Google OAuth consent screen is in **testing** mode. Until Google verifies the app, only accounts added as test users in the Google Cloud project can sign in. Anyone else will see an "access blocked" screen.

## Parsing MAMA

MAMA is a Hebrew, right-to-left Moodle site, and its data needed some cleanup before it was useful in Google.

- **Course names.** Moodle course titles look like `ID - Name - Day - Time` or `ID | Name`. A regex strips the leading numeric ID and keeps only the first segment. A dash counts as a separator only when it has a space on at least one side, so a hyphenated name like "Pre-Calculus" stays intact. A trailing Hebrew "lecture" suffix is dropped too.
- **Assignment titles.** Moodle wraps assignment titles in a Hebrew instruction ("you must submit '...'"). The parser strips that prefix and accepts straight quotes as well as curly quotes (`‘ ’ “ ”`), since both show up.
- **Assignments vs. quizzes.** They are different Moodle modules with different event types: `mod_assign` with a `due` event, and `mod_quiz` with a `close` event. Quizzes are only included when the setting is on.
- **Two sources, one list.** The server-rendered calendar block and the timeline block (which loads later) are merged by Moodle's course-module ID, keeping the more precise due time when one source has it.
- **Time zone.** All dates are interpreted in `Asia/Jerusalem`, including daylight saving changes. A deadline with only a date and no time is treated as due at 23:59:59 that day.

## Design Decisions

**No backend.** All logic runs inside the extension, and Google access goes through `chrome.identity`. There is no server to host, no database of user data, and no credentials leave the browser. The trade-off is that the extension can only sync while you visit MAMA, since it reuses your existing MAMA session instead of logging in on its own.

**Idempotent sync keyed on the Moodle ID.** Every Calendar event stores the Moodle course-module ID in a private extended property, and every task carries a `[MAMA-ID:…]` marker and a content hash in its notes. A sync looks up the existing item by that ID, then creates, updates, or skips it depending on whether the hash or title changed. Running the sync ten times gives the same result as running it once, and editing a deadline on MAMA updates the existing task instead of adding a second one.

**Past items are left alone.** Once a deadline has passed, the sync never creates, deletes, or rewrites that item. The only exception is a title fix, such as a cleaner course name, so old tasks stay consistent with new ones.

**Read the page Moodle already loaded.** Instead of scraping separate pages, the content script reads the dashboard's calendar data and asks Moodle's own AJAX service for details. It falls back to the assignment page when that call doesn't return the details, and caches results for ten minutes.

## Challenges & Learnings

**The timeline block loads after the page.** The timeline is filled in by Moodle's JavaScript after the page finishes loading, so reading it right away returns nothing. The content script waits for it with a `MutationObserver` (with a three-second timeout), then merges it with the calendar block.

**Dates without times.** Google Tasks only stores a due date, and many Moodle deadlines arrive as a bare date. Deciding when something is "past" needed one clear rule, so date-only deadlines count as the end of that day in Israel time. The exact due time, when known, goes into the task notes and the calendar event.

## Testing

```bash
npm test
```

The Vitest suite (49 tests across three files) covers:

- `parser.test.ts`: calendar and timeline parsing, title cleanup including quote variants, quiz filtering, and merging the two sources.
- `enricher.test.ts`: course name cleanup and HTML-to-text conversion for descriptions.
- `syncEngine.test.ts`: content hashing, timed vs. all-day calendar events, and create/update/skip/rename behavior against mocked Google APIs, including keeping completed tasks completed.

## Roadmap

- Get the Google OAuth consent screen verified and publish the extension on the Chrome Web Store, so any student can install it and sign in with Google.

## Author

Ido Dai · [LinkedIn](https://www.linkedin.com/in/ido-dai-2269851a9/)
