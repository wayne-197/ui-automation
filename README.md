# Web UI Automation

A small Autosana-style web UI testing app for web applications.

## What it does

- React frontend for creating test jobs with a title, target URL, and natural-language prompt.
- Node/Express backend with an in-memory async queue.
- Playwright opens the target page, captures a screenshot, and collects page metadata.
- OpenAI vision reviews the screenshot against the prompt when `OPENAI_API_KEY` is set.

## Run locally

```bash
npm install
npx playwright install chromium
cp .env.example .env
npm run dev
```

Frontend: http://127.0.0.1:5173

Backend: http://127.0.0.1:4000

## Notes

The queue is intentionally in-memory for the first version. Swap `server/queue.js` for BullMQ or another persistent queue when you need retries across restarts, distributed workers, or long-running history.
