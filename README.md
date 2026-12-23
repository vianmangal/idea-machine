# Idea Machine

A tiny studio tool for The Moon Devs task: type the idea behind a song or short film, and get a YouTube release kit back — **six titles, a description and hashtags** — ready to paste.

Built with Next.js (App Router), React, TypeScript and Zod. One page, one server-side API route, no database.

![Idea Machine screenshot](docs/screenshot.jpg)

## What it does

- Pick **Song** or **Short film**, describe the topic, optionally add a vibe/genre.
- Get back:
  - **6 YouTube titles** with different angles (curiosity, emotional, searchable, cinematic, …) and a character count next to each (YouTube's limit is 70).
  - **A ready description**: two-line hook, short story paragraphs, a credits block with `[placeholders]` instead of invented facts, and a call to action.
  - **12–15 hashtags** — tap one to copy it, or copy them all.
  - **Bonus:** a thumbnail idea and a pinned comment.
- One click **copies the full release kit** as plain text.
- **Regenerate** asks for a fresh take on the same brief; **Recent** keeps your last 5 kits in this browser (`localStorage`).

### Demo mode

No AI key set? The app still runs so you can click through the whole flow. The API route returns a clearly labelled "Demo copy" sample assembled from your topic by a small deterministic template generator (`lib/demo.ts`), and the sheet carries a demo stamp and note. **Add one API key and it switches to real AI generation automatically.**

## Look and feel

Styled like an in-house print studio's release sheet: warm paper, ink black, vermilion red, condensed poster type (Anton), a plain grotesque (Archivo) and mono labels (IBM Plex Mono), hard rules and offset-ink shadows. It is hand-written CSS with no UI kit or CSS framework, and the OG image in `public/og.png` matches.

## Run it locally

Requires Node.js 20.9+ (built on Node 24).

```bash
npm install
cp .env.example .env.local   # optional: add an AI key to leave demo mode
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
npm run build && npm run start   # production build
npm run typecheck                # tsc --noEmit
```

## Connect an AI provider

Add **one** of these to `.env.local` (or to your Vercel project settings). The key is only read in the server-side API route — it is never sent to the browser.

| Provider | Env variable | Optional model override | Default model |
| --- | --- | --- | --- |
| Google Gemini | `GEMINI_API_KEY` | `GEMINI_MODEL` | `gemini-2.5-flash` |
| OpenAI | `OPENAI_API_KEY` | `OPENAI_MODEL` | `gpt-4o-mini` |
| Groq | `GROQ_API_KEY` | `GROQ_MODEL` | `llama-3.3-70b-versatile` |
| OpenRouter | `OPENROUTER_API_KEY` | `OPENROUTER_MODEL` | `openai/gpt-4o-mini` |

- Any one key is enough. If several are set, the order above is used, or force one with `AI_PROVIDER=gemini|openai|groq|openrouter`.
- Gemini has a free tier at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) — that is the quickest way to try it.
- All four providers are called with plain `fetch`; there is no AI SDK to install. Gemini uses JSON response mode, and the OpenAI-compatible providers use `response_format: { type: "json_object" }` (with an automatic retry without it if a model rejects that parameter).

## Deploy on Vercel

1. Push this folder to a public GitHub repository.
2. Import the repo at [vercel.com/new](https://vercel.com/new) — Next.js is detected automatically, no build settings to change.
3. In **Settings → Environment Variables**, add `GEMINI_API_KEY` (or any key from the table above) and redeploy.
4. Optional: on Vercel's Hobby plan the route is already allowed up to 60 seconds (`export const maxDuration = 60` in the route).

That's it — the live link is shareable, and the key stays in Vercel's server environment.

## How it works

```
app/
  layout.tsx              fonts (Anton + Archivo + IBM Plex Mono), metadata
  page.tsx                renders the single-page UI
  globals.css             hand-written print-studio design system (no CSS framework)
  icon.svg                favicon (red print asterisk)
  api/generate/route.ts   POST /api/generate — the only backend
components/
  IdeaMachine.tsx         form, loading/empty/result states, history, toasts
  icons.tsx               small inline SVG icon set
lib/
  schema.ts               Zod schemas + shared types
  prompt.ts               system prompt and user prompt builder
  providers.ts            Gemini / OpenAI / Groq / OpenRouter fetch adapters
  normalize.ts            tolerant JSON extraction, validation, cleanup
  demo.ts                 clearly-labelled offline sample generator
```

Request flow:

1. The browser posts `{ topic, kind, vibe, variation }` to `/api/generate`.
2. The route validates the body with Zod and applies a small in-memory rate limit (12 requests/minute per IP, best-effort on serverless).
3. If no provider key is configured it returns the demo sample. Otherwise it calls the configured provider with a carefully constrained prompt: JSON only, 6 titles under 70 characters from different angles, a 120–200 word description with a hook and bracketed credit placeholders, 12–15 hashtags, plus the two bonus fields.
4. The model's reply goes through `extractJson` (handles code fences or stray prose), Zod validation, and `normalizeIdeaResult` (dedupes titles and hashtags, tidies whitespace). If the output is unparseable, the route retries once automatically, then shows a friendly error.
5. Provider failures are mapped to readable messages (bad key, rate limit, timeout, …) without leaking the key. The UI shows them inline.

Why this shape: a 3–4 hour tool should be something the studio can actually run. Keeping the key server-side, handling model misbehaviour, and giving clear failure states matter more than extra features.

## What I'd add next

- **Streaming** so titles appear as the model writes instead of after one wait.
- **Tone presets** (mysterious, playful, heartfelt) and a "more like this / less like this" refinement on individual titles.
- **Better persistence**: save kits to a shared project with a lightweight database so a whole studio can see them, instead of `localStorage`.
- **Provider fallback** if the first provider errors, plus per-IP rate limiting backed by Upstash/Redis for a real public deployment.
- **One-click YouTube hand-off**: a small "Open YouTube Studio" step and validation for title/description limits.

## Notes

- The rate limiter lives in memory and resets when the serverless instance restarts — fine for a studio tool, not a DDoS shield.
- No real names, links or facts are invented: the prompt asks for bracketed placeholders in the credits so the model doesn't hallucinate.
- No tracking, no cookies, no database.
