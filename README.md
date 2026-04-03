# TrailNotes

TrailNotes is a Chrome extension that transforms passive browsing into structured learning by capturing, organizing, and visualizing a user's journey across the web.

Instead of isolated bookmarks or detached notes, TrailNotes builds a contextual "learning trail" that shows **how** understanding was formed over time.

## Problem

When users learn through browsing:

- information gets scattered across tabs and websites
- discovery flow is lost once tabs are closed
- notes lose context (where they came from and why they mattered)
- existing tools save content, but not learning sequence

## Solution

TrailNotes captures highlights and screenshots with automatic context, then groups them into chronological learning sessions and visualizes the flow on the new tab page.

## Core Features (MVP)

### 1) Smart Capture

Users can:

- highlight and save text snippets
- capture screenshots from the current page

Each capture includes:

- page title
- URL
- timestamp

### 2) Automatic Learning Sessions

Captures are grouped into sessions based on browsing continuity (time gap + domain/page transitions).

Example flow:

`Google Search -> Blog -> Docs -> StackOverflow`

### 3) Learning Roadmap (New Tab)

On each new tab, show:

- latest session overview (ordered pages and transitions)
- key takeaways from captures
- previous sessions list

### 4) Contextual Visualization

Represent learning as a path, not a flat list:

- sources used
- sequence followed
- understanding progression

## Key Innovation

TrailNotes emphasizes **"how you learned"**, not just **"what you saved"** by preserving:

- sequence
- context
- intent

## Suggested Technical Architecture

### Chrome Extension Components

- **Service Worker (background):**
  - receives capture events
  - manages session lifecycle
  - persists data in `chrome.storage.local` (or IndexedDB for larger payloads)
- **Content Script:**
  - reads selected text
  - triggers capture actions from context menu or floating UI
- **Popup UI:**
  - quick capture controls
  - current-session preview
- **New Tab Page:**
  - roadmap visualization
  - key takeaways
  - session history
- **Options Page (optional MVP+):**
  - settings for session timeout and privacy exclusions

### Data Model (MVP)

```ts
type CaptureType = "text" | "screenshot";

interface Capture {
  id: string;
  sessionId: string;
  type: CaptureType;
  content: string; // text snippet or screenshot reference
  pageTitle: string;
  url: string;
  timestamp: number;
}

interface PageVisit {
  id: string;
  sessionId: string;
  pageTitle: string;
  url: string;
  visitedAt: number;
}

interface LearningSession {
  id: string;
  startedAt: number;
  endedAt: number;
  topicHint?: string; // inferred from early captures/search query
  captureIds: string[];
  visitIds: string[];
}
```

### Session Grouping Heuristic (MVP)

Create/continue session based on:

- same browser activity window
- no inactivity gap greater than `N` minutes (default: 30)
- contiguous topical browsing inferred from recent URLs/titles

Start a new session when:

- inactivity exceeds threshold
- user explicitly starts a new session (optional control)

## User Flow

1. User browses normally.
2. User captures highlights/screenshots.
3. Extension logs context and links captures to active session.
4. On opening new tab:
   - roadmap is rendered
   - takeaways are surfaced
   - history is available

## Build Plan

### Phase 1: Foundation

- set up Manifest V3 extension scaffold
- implement storage layer and IDs
- add text capture from selection

### Phase 2: Session Intelligence

- add page visit tracking
- implement session grouping heuristic
- add screenshot capture support

### Phase 3: New Tab Experience

- build roadmap timeline UI
- show key takeaways panel
- add session history navigation

### Phase 4: Enhancements

- AI session summary
- cross-session graph
- resume-learning suggestions
- export to structured notes

## Privacy Principles

- all data stays local by default
- explicit opt-in for cloud sync/future AI features
- domain exclusion list support
- one-click session deletion

## Use Cases

- students researching unfamiliar topics
- developers debugging or learning frameworks
- researchers collecting evidence trails
- lifelong learners exploring complex subjects

---

If you want, the next step is for me to scaffold the actual extension code (`manifest.json`, background worker, content script, popup, and a first new tab roadmap UI) in this folder.
