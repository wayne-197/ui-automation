# UI Automation Current Flow HLD

Edit this file directly to add boxes, labels, or notes. The diagram is written in Mermaid.

```mermaid
flowchart LR
  U["User"] --> UI["React UI<br/>Runs, Recordings, Reports"]

  UI -->|"Web test: /api/jobs"| API["Express Backend"]
  UI -->|"Mobile test + app upload: /api/mobile-jobs"| API

  API --> Q["JobQueue<br/>in-memory, concurrency 1"]
  Q --> R["Runner Router<br/>runUiTest"]

  R -->|"targetType = web"| W["Web Runner<br/>Playwright Chromium"]
  R -->|"targetType = mobile"| M["Mobile Runner<br/>Appium path"]

  W --> C["Client Context Loader"]
  M --> C

  C --> DB["Postgres<br/>client_profiles<br/>client_memories<br/>run_summaries"]
  C --> FS["Local Client Folder<br/>artifacts/clients/client-id"]

  W --> OAI["OpenAI<br/>planning, review, failure analysis"]
  OAI --> W

  W --> P["Playwright Actions<br/>click, fill, press, wait, assert"]
  P --> W

  M --> APP["Uploaded App<br/>APK, AAB, IPA, APP, ZIP"]
  APP --> FS
  M --> APPIUM["Appium + Android SDK<br/>UiAutomator2 + Emulator/Device"]

  W --> ART["Artifacts<br/>recording, screenshot, report"]
  M --> ART
  ART --> FS

  W --> RES["Result Payload<br/>analysis, trace, videoUrl"]
  M --> RES

  RES --> API
  API -->|"SSE / fetch updates"| UI

  subgraph ClientStorage["Client Storage"]
    DB
    FS
  end

  subgraph Execution["Execution Layer"]
    W
    M
    P
    APPIUM
  end
```

## Notes

```text
User enters prompt
        ↓
Frontend sends job
        ↓
Backend queues job
        ↓
Runner loads client memory/context
        ↓
Web: Playwright + OpenAI agent loop
Mobile: uploaded app + Appium path
        ↓
Recording/report/screenshot saved
        ↓
Run summary saved to Postgres
        ↓
Client context updated locally
        ↓
UI shows report and recording
```

## Local Storage

```text
artifacts/clients/<client-id>/
  apps/
  context/
  videos/
  reports/
```
