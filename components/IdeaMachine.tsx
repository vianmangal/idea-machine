"use client";

import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { GenerateResponse, Kind } from "@/lib/schema";
import {
  AlertIcon,
  ArrowIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  FilmIcon,
  MoonIcon,
  RefreshIcon,
  SongIcon,
  SparkleIcon,
} from "./icons";

const VIBES = ["dreamy", "gritty", "upbeat", "melancholic", "cinematic", "lo-fi", "nostalgic"];

type Example = { kind: Kind; topic: string; vibe: string; label: string };

const EXAMPLES: Example[] = [
  {
    kind: "song",
    topic: "Driving home at 3am after seeing someone you miss",
    vibe: "synthwave",
    label: "3am drive home",
  },
  {
    kind: "song",
    topic: "A summer that ended faster than you expected",
    vibe: "dreamy indie pop",
    label: "A summer that ended too soon",
  },
  {
    kind: "film",
    topic: "A robot janitor who secretly teaches itself to dance",
    vibe: "warm sci-fi",
    label: "The robot who learned to dance",
  },
  {
    kind: "film",
    topic: "The last video store in a small town is closing down",
    vibe: "nostalgic",
    label: "The last video store",
  },
];

const STATUS_MESSAGES = [
  "Reading the room…",
  "Tuning the hook…",
  "Cutting the trailer…",
  "Writing the credits…",
];

const HISTORY_KEY = "idea-machine:history:v1";
const MAX_HISTORY = 5;

type HistoryItem = GenerateResponse & { createdAt: number };

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "-1000px";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

function buildKitText(result: GenerateResponse): string {
  const lines = [
    `RELEASE KIT — ${result.topic}`,
    `${result.kind === "song" ? "Song" : "Short film"}${result.vibe ? ` · ${result.vibe}` : ""}`,
    "",
    "TITLES",
    ...result.titles.map((title, index) => `${index + 1}. ${title}`),
    "",
    "DESCRIPTION",
    result.description,
    "",
    "HASHTAGS",
    result.hashtags.join(" "),
  ];
  if (result.thumbnailIdea) lines.push("", "THUMBNAIL IDEA", result.thumbnailIdea);
  if (result.pinnedComment) lines.push("", "PINNED COMMENT", result.pinnedComment);
  return lines.join("\n");
}

function isHistoryItem(value: unknown): value is HistoryItem {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.topic === "string" &&
    (item.kind === "song" || item.kind === "film") &&
    Array.isArray(item.titles) &&
    typeof item.description === "string" &&
    Array.isArray(item.hashtags) &&
    typeof item.createdAt === "number"
  );
}

export default function IdeaMachine() {
  const [form, setForm] = useState<{ kind: Kind; topic: string; vibe: string }>({
    kind: "song",
    topic: "",
    vibe: "",
  });
  const [result, setResult] = useState<GenerateResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [statusIndex, setStatusIndex] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const resultsRef = useRef<HTMLElement | null>(null);
  const activeRequest = useRef(0);
  const inFlight = useRef(false);
  const lastRequestKey = useRef<string | null>(null);
  const variationRef = useRef(0);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load recent kits from this browser.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(HISTORY_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setHistory(parsed.filter(isHistoryItem).slice(0, MAX_HISTORY));
        }
      }
    } catch {
      // localStorage can be unavailable in private mode — history is optional.
    }
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  // Rotate the loading message so a slow model still feels alive.
  useEffect(() => {
    if (!loading) {
      setStatusIndex(0);
      return;
    }
    const id = window.setInterval(() => {
      setStatusIndex((index) => (index + 1) % STATUS_MESSAGES.length);
    }, 1700);
    return () => window.clearInterval(id);
  }, [loading]);

  function notify(message: string) {
    setToast(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2200);
  }

  function remember(next: GenerateResponse) {
    const item: HistoryItem = { ...next, createdAt: Date.now() };
    const rest = history.filter(
      (entry) =>
        !(entry.kind === item.kind && entry.topic === item.topic && entry.vibe === item.vibe),
    );
    const updated = [item, ...rest].slice(0, MAX_HISTORY);
    setHistory(updated);
    try {
      window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
    } catch {
      // ignore quota / private-mode errors
    }
  }

  function requestKeyFor(state: { kind: Kind; topic: string; vibe: string }) {
    return `${state.kind}|${state.topic.trim().toLowerCase()}|${state.vibe.trim().toLowerCase()}`;
  }

  async function generate(override?: Partial<{ kind: Kind; topic: string; vibe: string }>) {
    if (inFlight.current) return;
    const nextForm = { ...form, ...override };
    if (override) setForm(nextForm);

    const topic = nextForm.topic.trim();
    if (topic.length < 2) {
      setError("Give me a topic with at least 2 characters so there's something to work with.");
      inputRef.current?.focus();
      return;
    }

    const requestKey = requestKeyFor(nextForm);
    const variation = lastRequestKey.current === requestKey ? variationRef.current + 1 : 0;
    const requestId = ++activeRequest.current;
    inFlight.current = true;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          topic,
          kind: nextForm.kind,
          vibe: nextForm.vibe.trim(),
          variation,
        }),
      });
      const data: unknown = await res.json().catch(() => null);
      if (requestId !== activeRequest.current) return;

      if (!res.ok) {
        const message =
          data && typeof data === "object" && "error" in data && typeof data.error === "string"
            ? data.error
            : `Something went wrong (HTTP ${res.status}). Try again in a moment.`;
        throw new Error(message);
      }

      if (
        !data ||
        typeof data !== "object" ||
        !Array.isArray((data as GenerateResponse).titles) ||
        typeof (data as GenerateResponse).description !== "string"
      ) {
        throw new Error("The server sent back an unexpected response. Try again.");
      }

      const nextResult = data as GenerateResponse;
      lastRequestKey.current = requestKey;
      variationRef.current = variation;
      setResult(nextResult);
      remember(nextResult);

      if (window.matchMedia("(max-width: 980px)").matches) {
        window.requestAnimationFrame(() => {
          resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        });
      }
    } catch (err) {
      if (requestId !== activeRequest.current) return;
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Couldn't generate your kit. Check your connection and try again.";
      setError(message);
    } finally {
      if (requestId === activeRequest.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void generate();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void generate();
    }
  }

  function applyExample(example: Example) {
    setForm({ kind: example.kind, topic: example.topic, vibe: example.vibe });
    setError(null);
    if (window.matchMedia("(max-width: 980px)").matches) {
      formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    window.requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
  }

  function restoreFromHistory(item: HistoryItem) {
    if (inFlight.current) return;
    const restored: GenerateResponse = { ...item };
    setForm({ kind: item.kind, topic: item.topic, vibe: item.vibe ?? "" });
    setResult(restored);
    setError(null);
    lastRequestKey.current = requestKeyFor({
      kind: item.kind,
      topic: item.topic,
      vibe: item.vibe ?? "",
    });
    variationRef.current = 0;
    window.requestAnimationFrame(() => {
      resultsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  function clearHistory() {
    setHistory([]);
    try {
      window.localStorage.removeItem(HISTORY_KEY);
    } catch {
      // ignore
    }
  }

  async function copyFullKit() {
    if (!result) return;
    const ok = await copyToClipboard(buildKitText(result));
    notify(ok ? "Full release kit copied — paste it into YouTube." : "Couldn't copy. Select the text and copy it manually.");
  }

  const topicPlaceholder =
    form.kind === "song"
      ? "e.g. A synthwave track about driving home at 3am after seeing someone you miss."
      : "e.g. A short film about a robot janitor who secretly teaches itself to dance.";
  const canGenerate = form.topic.trim().length >= 2 && !loading;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <MoonIcon width={18} height={18} />
          </span>
          <span className="brand-text">
            <span className="brand-name">Idea Machine</span>
            <span className="brand-sub">Release copy for songs &amp; short films</span>
          </span>
        </div>
        <span className="topbar-note">A studio tool</span>
      </header>

      <section className="hero">
        <div className="hero-moon" aria-hidden="true" />
        <p className="eyebrow">Song or short film → YouTube release kit</p>
        <h1>
          From a spark to a <em>release</em>.
        </h1>
        <p className="hero-sub">
          Type the idea behind your next piece. Get six YouTube titles, a ready-to-paste
          description and hashtags in seconds.
        </p>
      </section>

      <div className="workspace">
        <form
          ref={formRef}
          className="panel form-panel"
          onSubmit={handleSubmit}
          onKeyDown={handleKeyDown}
          aria-label="Release idea"
        >
          <div className="field">
            <span className="field-label" id="kind-label">
              <span className="field-num">01</span> The piece
            </span>
            <div className="segmented" role="group" aria-labelledby="kind-label">
              <button
                type="button"
                aria-pressed={form.kind === "song"}
                onClick={() => setForm((f) => ({ ...f, kind: "song" }))}
              >
                <SongIcon width={16} height={16} />
                Song
              </button>
              <button
                type="button"
                aria-pressed={form.kind === "film"}
                onClick={() => setForm((f) => ({ ...f, kind: "film" }))}
              >
                <FilmIcon width={16} height={16} />
                Short film
              </button>
            </div>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="topic">
              <span className="field-num">02</span> What&apos;s it about?
            </label>
            <div className="textarea-wrap">
              <textarea
                ref={inputRef}
                id="topic"
                name="topic"
                className="textarea"
                value={form.topic}
                onChange={(event) => setForm((f) => ({ ...f, topic: event.target.value }))}
                placeholder={topicPlaceholder}
                rows={4}
                maxLength={400}
                required
                autoComplete="off"
                spellCheck
                aria-describedby="topic-hint"
              />
              <span className="char-count" aria-hidden="true">
                {form.topic.length}/400
              </span>
            </div>
            <p id="topic-hint" className="field-hint">
              Paste a lyric, a logline or a feeling — specifics make sharper copy.
            </p>
          </div>

          <div className="field">
            <label className="field-label" htmlFor="vibe">
              <span className="field-num">03</span> Vibe or genre <span className="optional">optional</span>
            </label>
            <input
              id="vibe"
              name="vibe"
              className="text-input"
              type="text"
              value={form.vibe}
              onChange={(event) => setForm((f) => ({ ...f, vibe: event.target.value }))}
              placeholder="e.g. dreamy synthwave, warm sci-fi"
              maxLength={80}
              autoComplete="off"
            />
            <div className="chip-row" aria-label="Quick vibe picks">
              {VIBES.map((vibe) => {
                const active = form.vibe.trim().toLowerCase() === vibe;
                return (
                  <button
                    key={vibe}
                    type="button"
                    className={`chip-btn${active ? " is-active" : ""}`}
                    aria-pressed={active}
                    onClick={() => setForm((f) => ({ ...f, vibe: active ? "" : vibe }))}
                  >
                    {vibe}
                  </button>
                );
              })}
            </div>
          </div>

          {error && (
            <div className="error-box" role="alert">
              <AlertIcon width={16} height={16} />
              <span>{error}</span>
            </div>
          )}

          <button type="submit" className="generate-btn" disabled={!canGenerate}>
            {loading ? (
              <>
                <span className="spinner" aria-hidden="true" />
                Writing your kit…
              </>
            ) : (
              <>
                <SparkleIcon width={17} height={17} />
                Generate release kit
              </>
            )}
          </button>
          <div className="form-hint">
            <span>Six titles, a description, hashtags.</span>
            <span className="kbd-hint">
              <kbd>⌘</kbd>
              <span>/</span>
              <kbd>Ctrl</kbd>
              <span>+</span>
              <kbd>↵</kbd>
            </span>
          </div>
        </form>

        <section className="results-col" ref={resultsRef} aria-label="Results">
          {loading ? (
            <LoadingPanel kind={form.kind} status={STATUS_MESSAGES[statusIndex]!} />
          ) : result ? (
            <ResultPanel result={result} loading={loading} onRegenerate={() => void generate()} onCopyKit={() => void copyFullKit()} />
          ) : (
            <EmptyPanel onPick={applyExample} />
          )}
        </section>
      </div>

      {history.length > 0 && (
        <div className="recent" aria-label="Recent ideas">
          <span className="recent-label">
            <ClockIcon width={13} height={13} />
            Recent
          </span>
          <div className="recent-list">
            {history.map((item) => (
              <button
                key={`${item.createdAt}-${item.topic}`}
                type="button"
                className="recent-chip"
                onClick={() => restoreFromHistory(item)}
                title={`${item.kind === "song" ? "Song" : "Short film"}: ${item.topic}`}
              >
                <span className="recent-kind">{item.kind === "song" ? "Song" : "Film"}</span>
                <span className="recent-topic">{item.topic}</span>
              </button>
            ))}
            <button type="button" className="recent-clear" onClick={clearHistory}>
              Clear
            </button>
          </div>
        </div>
      )}

      <footer className="foot">
        <span>Idea Machine — built for The Moon Devs&apos; AI-first developer task.</span>
        <span>Next.js · one server-side API route · your AI key never reaches the browser.</span>
      </footer>

      <div className={`toast${toast ? " is-visible" : ""}`} role="status" aria-live="polite">
        {toast && (
          <>
            <CheckIcon width={15} height={15} />
            {toast}
          </>
        )}
      </div>
    </div>
  );
}

function CopyButton({
  text,
  label = "Copy",
  copiedLabel = "Copied",
  iconOnly = false,
  ariaLabel,
}: {
  text: string;
  label?: string;
  copiedLabel?: string;
  iconOnly?: boolean;
  ariaLabel?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    const ok = await copyToClipboard(text);
    if (!ok) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <button
      type="button"
      className={`copy-btn${copied ? " is-copied" : ""}${iconOnly ? " is-icon" : ""}`}
      onClick={() => void handleCopy()}
      aria-label={copied ? copiedLabel : ariaLabel ?? `${label}: ${text.slice(0, 70)}`}
    >
      {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
      {!iconOnly && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}

function HashtagChip({ tag }: { tag: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function handleCopy() {
    const ok = await copyToClipboard(tag);
    if (!ok) return;
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <li>
      <button
        type="button"
        className={`tag-chip${copied ? " is-copied" : ""}`}
        onClick={() => void handleCopy()}
        aria-label={`Copy ${tag}`}
        title="Click to copy"
      >
        {copied && <CheckIcon width={12} height={12} />}
        <span>{tag}</span>
      </button>
    </li>
  );
}

function LoadingPanel({ kind, status }: { kind: Kind; status: string }) {
  return (
    <article className="panel loading-panel" role="status" aria-live="polite">
      <div className="orbit" aria-hidden="true">
        <span className="orbit-dot" />
        <MoonIcon width={22} height={22} />
      </div>
      <p className="loading-title">{status}</p>
      <p className="loading-sub">
        Writing titles, a description and hashtags for your {kind === "film" ? "short film" : "song"}.
      </p>
      <div className="skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
        <span />
      </div>
    </article>
  );
}

function EmptyPanel({ onPick }: { onPick: (example: Example) => void }) {
  return (
    <article className="panel empty-panel">
      <p className="eyebrow eyebrow-small">What you get</p>
      <h2 className="empty-title">
        A full release kit, <em>in one pass.</em>
      </h2>
      <ul className="feature-grid">
        <li>
          <span className="feature-num">01</span>
          <strong>Six YouTube titles</strong>
          <p>Curiosity, emotional, searchable, cinematic — different angles, each under 70 characters.</p>
        </li>
        <li>
          <span className="feature-num">02</span>
          <strong>A ready description</strong>
          <p>Hook first, then the story, credit placeholders and a call to action.</p>
        </li>
        <li>
          <span className="feature-num">03</span>
          <strong>12–15 hashtags</strong>
          <p>Broad and niche tags. Copy the lot in one click, or tap a single tag.</p>
        </li>
        <li>
          <span className="feature-num">04</span>
          <strong>Two bonus extras</strong>
          <p>A thumbnail concept and a pinned comment to start the conversation.</p>
        </li>
      </ul>
      <div className="examples">
        <p className="eyebrow eyebrow-small">No idea yet? Start from a spark</p>
        <div className="example-list">
          {EXAMPLES.map((example) => (
            <button
              key={example.label}
              type="button"
              className="example-btn"
              onClick={() => onPick(example)}
              aria-label={`Use example ${example.kind === "song" ? "song" : "short film"}: ${example.topic}`}
            >
              <span className={`example-kind${example.kind === "film" ? " is-film" : ""}`}>
                {example.kind === "song" ? "Song" : "Film"}
              </span>
              <span className="example-label">{example.label}</span>
              <ArrowIcon width={15} height={15} />
            </button>
          ))}
        </div>
      </div>
    </article>
  );
}

function Block({
  index,
  title,
  action,
  children,
}: {
  index: string;
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="block">
      <div className="block-head">
        <h3>
          <span className="block-num">{index}</span>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ResultPanel({
  result,
  loading,
  onRegenerate,
  onCopyKit,
}: {
  result: GenerateResponse;
  loading: boolean;
  onRegenerate: () => void;
  onCopyKit: () => void;
}) {
  const isDemo = result.source === "demo";
  const kindLabel = result.kind === "song" ? "Song" : "Short film";

  return (
    <article className="panel result-panel" aria-label="Release kit">
      <header className="result-head">
        <div className="result-heading">
          <p className="eyebrow eyebrow-small">
            {kindLabel}
            {result.vibe ? ` · ${result.vibe}` : ""}
          </p>
          <h2 className="result-topic" title={result.topic}>
            {result.topic}
          </h2>
        </div>
        <div className="result-controls">
          <span className={`pill${isDemo ? " pill-demo" : ""}`}>
            <span className="pill-dot" aria-hidden="true" />
            {isDemo ? "Demo · sample copy" : `AI · ${result.provider}`}
          </span>
          <button type="button" className="ghost-btn" onClick={onRegenerate} disabled={loading}>
            <RefreshIcon width={14} height={14} />
            <span>Regenerate</span>
          </button>
        </div>
      </header>

      {isDemo && (
        <p className="demo-note">
          <strong>Demo mode:</strong> no AI key is set on this server, so this is sample copy assembled
          from your topic. Add a key from <code>.env.example</code> and redeploy for real generation.
        </p>
      )}

      <Block
        index="01"
        title="Titles"
        action={
          <CopyButton
            text={result.titles.join("\n")}
            label="Copy all"
            ariaLabel="Copy all titles"
          />
        }
      >
        <ol className="title-list">
          {result.titles.map((title, index) => (
            <li className="title-row" key={`${index}-${title}`}>
              <span className="title-idx" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <p className="title-text">{title}</p>
              <span
                className={`title-count${title.length > 70 ? " is-over" : ""}`}
                title={title.length > 70 ? "Over YouTube's 70-character title limit" : `${title.length} characters`}
              >
                {title.length}
              </span>
              <CopyButton text={title} ariaLabel={`Copy title ${index + 1}: ${title}`} />
            </li>
          ))}
        </ol>
      </Block>

      <Block
        index="02"
        title="Description"
        action={<CopyButton text={result.description} ariaLabel="Copy description" />}
      >
        <div className="description-text">{result.description}</div>
      </Block>

      <Block
        index="03"
        title="Hashtags"
        action={
          <CopyButton
            text={result.hashtags.join(" ")}
            label="Copy all"
            ariaLabel="Copy all hashtags"
          />
        }
      >
        <ul className="tag-cloud">
          {result.hashtags.map((tag) => (
            <HashtagChip key={tag} tag={tag} />
          ))}
        </ul>
      </Block>

      {(result.thumbnailIdea || result.pinnedComment) && (
        <Block index="04" title="Go further">
          <div className="extra-grid">
            {result.thumbnailIdea && (
              <div className="extra-card">
                <div className="extra-head">
                  <span>Thumbnail idea</span>
                  <CopyButton
                    text={result.thumbnailIdea}
                    iconOnly
                    ariaLabel="Copy thumbnail idea"
                  />
                </div>
                <p>{result.thumbnailIdea}</p>
              </div>
            )}
            {result.pinnedComment && (
              <div className="extra-card">
                <div className="extra-head">
                  <span>Pinned comment</span>
                  <CopyButton
                    text={result.pinnedComment}
                    iconOnly
                    ariaLabel="Copy pinned comment"
                  />
                </div>
                <p>{result.pinnedComment}</p>
              </div>
            )}
          </div>
        </Block>
      )}

      <footer className="result-footer">
        <button type="button" className="kit-btn" onClick={onCopyKit}>
          <CopyIcon width={16} height={16} />
          Copy full release kit
        </button>
      </footer>
    </article>
  );
}
