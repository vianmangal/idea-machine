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
  AsteriskIcon,
  CheckIcon,
  CopyIcon,
  FilmIcon,
  RefreshIcon,
  SongIcon,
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
  "Drafting titles",
  "Writing the description",
  "Picking hashtags",
  "Setting the type",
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

      if (window.matchMedia("(max-width: 900px)").matches) {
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
    if (window.matchMedia("(max-width: 900px)").matches) {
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
    notify(
      ok
        ? "Full kit copied — paste it into YouTube."
        : "Couldn't copy. Select the text and copy it manually.",
    );
  }

  const topicPlaceholder =
    form.kind === "song"
      ? "e.g. A synthwave track about driving home at 3am after seeing someone you miss."
      : "e.g. A short film about a robot janitor who secretly teaches itself to dance.";
  const canGenerate = form.topic.trim().length >= 2 && !loading;

  return (
    <div className="page">
      <header className="masthead">
        <div className="brand">
          <AsteriskIcon className="brand-mark" width={20} height={20} />
          <span className="brand-name">Idea Machine</span>
        </div>
        <span className="masthead-meta">Studio tool — The Moon Devs</span>
      </header>

      <section className="hero">
        <h1>
          Six titles<span className="red">.</span>
          <br />
          One description<span className="red">.</span>
          <br />
          Every hashtag<span className="red">.</span>
        </h1>
        <p className="hero-blurb">
          A release-copy tool for songs and short films. Type the idea behind your next piece and
          pull a ready-to-paste YouTube listing — titles, description, hashtags, even a thumbnail
          idea. Then get back to making the thing.
        </p>
      </section>

      <div className="workspace">
        <form
          ref={formRef}
          className="sheet brief"
          onSubmit={handleSubmit}
          onKeyDown={handleKeyDown}
          aria-label="Release idea"
        >
          <div className="sheet-strip">
            <span>The brief</span>
            <span>{form.kind === "song" ? "Song" : "Short film"}</span>
          </div>

          <div className="sheet-body">
            <div className="field">
              <span className="field-label" id="kind-label">
                What are you releasing?
              </span>
              <div className="segmented" role="group" aria-labelledby="kind-label">
                <button
                  type="button"
                  aria-pressed={form.kind === "song"}
                  onClick={() => setForm((f) => ({ ...f, kind: "song" }))}
                >
                  <SongIcon width={15} height={15} />
                  Song
                </button>
                <button
                  type="button"
                  aria-pressed={form.kind === "film"}
                  onClick={() => setForm((f) => ({ ...f, kind: "film" }))}
                >
                  <FilmIcon width={15} height={15} />
                  Short film
                </button>
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="topic">
                What&apos;s it about?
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
                A lyric, a logline, a feeling. Details make sharper copy.
              </p>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="vibe">
                Vibe or genre <span className="optional">Optional</span>
              </label>
              <input
                id="vibe"
                name="vibe"
                className="text-input"
                type="text"
                value={form.vibe}
                onChange={(event) => setForm((f) => ({ ...f, vibe: event.target.value }))}
                placeholder="e.g. synthwave, warm sci-fi, folk"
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
                <AlertIcon width={15} height={15} />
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
                  Generate release kit
                  <ArrowIcon width={15} height={15} />
                </>
              )}
            </button>
            <div className="form-hint">
              <span>Takes a few seconds</span>
              <span className="kbd-hint">
                <kbd>⌘</kbd>
                <span>/</span>
                <kbd>Ctrl</kbd>
                <span>+</span>
                <kbd>↵</kbd>
              </span>
            </div>
          </div>
        </form>

        <section className="results-col" ref={resultsRef} aria-label="Results">
          {loading ? (
            <LoadingSheet kind={form.kind} status={STATUS_MESSAGES[statusIndex]!} />
          ) : result ? (
            <ResultSheet
              result={result}
              loading={loading}
              onRegenerate={() => void generate()}
              onCopyKit={() => void copyFullKit()}
            />
          ) : (
            <EmptySheet onPick={applyExample} />
          )}
        </section>
      </div>

      {history.length > 0 && (
        <div className="recent" aria-label="Recent drafts">
          <span className="recent-label">Recent</span>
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
                {item.topic}
              </button>
            ))}
            <button type="button" className="recent-clear" onClick={clearHistory}>
              Clear
            </button>
          </div>
        </div>
      )}

      <footer className="foot">
        <span>Idea Machine — built by Vian Mangal for The Moon Devs&apos; AI-first developer task.</span>
        <span>Next.js · Gemini · no tracking</span>
      </footer>

      <div className={`toast${toast ? " is-visible" : ""}`} role="status" aria-live="polite">
        {toast && (
          <>
            <CheckIcon width={13} height={13} />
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
      className={`mini-btn copy-btn${copied ? " is-copied" : ""}${iconOnly ? " is-icon" : ""}`}
      onClick={() => void handleCopy()}
      aria-label={copied ? copiedLabel : ariaLabel ?? `${label}: ${text.slice(0, 70)}`}
    >
      {copied ? <CheckIcon width={12} height={12} /> : <CopyIcon width={12} height={12} />}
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
        {copied && <CheckIcon width={11} height={11} />}
        <span>{tag}</span>
      </button>
    </li>
  );
}

function EmptySheet({ onPick }: { onPick: (example: Example) => void }) {
  return (
    <article className="sheet empty-sheet">
      <div className="sheet-strip">
        <span>Release sheet</span>
        <span>Empty</span>
      </div>
      <div className="sheet-body">
        <h2 className="sheet-title">A finished YouTube listing.</h2>
        <p className="sheet-lede">Every sheet comes back with the same four things:</p>

        <dl className="manifest">
          <div>
            <dt>6</dt>
            <dd>
              <strong>Titles</strong> from six different angles — each one 70 characters or fewer.
            </dd>
          </div>
          <div>
            <dt>1</dt>
            <dd>
              <strong>Description</strong> with a two-line hook, a short story, credit placeholders
              and a call to action.
            </dd>
          </div>
          <div>
            <dt>12–15</dt>
            <dd>
              <strong>Hashtags</strong>, broad and niche. Copy one at a time or take the lot.
            </dd>
          </div>
          <div>
            <dt>+2</dt>
            <dd>
              <strong>Extras</strong> — a thumbnail concept and a pinned comment.
            </dd>
          </div>
        </dl>

        <div className="examples">
          <p className="kicker">Or start with one of these</p>
          <div className="example-list">
            {EXAMPLES.map((example) => (
              <button
                key={example.label}
                type="button"
                className="example-btn"
                onClick={() => onPick(example)}
                aria-label={`Use example ${example.kind === "song" ? "song" : "short film"}: ${example.topic}`}
              >
                <span className="example-kind">{example.kind === "song" ? "Song" : "Film"}</span>
                <span className="example-label">{example.label}</span>
                <ArrowIcon width={15} height={15} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

function LoadingSheet({ kind, status }: { kind: Kind; status: string }) {
  return (
    <article className="sheet loading-sheet" role="status" aria-live="polite">
      <div className="sheet-strip">
        <span>Release sheet</span>
        <span>Drafting</span>
      </div>
      <div className="sheet-body loading-body">
        <p className="kicker">Working</p>
        <p className="loading-title">
          {status}
          <span className="cursor" aria-hidden="true" />
        </p>
        <p className="loading-sub">
          Writing a release kit for your {kind === "film" ? "short film" : "song"}.
        </p>
        <div className="type-bars" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
      </div>
    </article>
  );
}

function Block({
  title,
  count,
  action,
  children,
}: {
  title: string;
  count?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="block">
      <div className="block-head">
        <h3>
          {title}
          {count && <span className="block-count">({count})</span>}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function ResultSheet({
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
  const titleIndex = String(result.titles.length).padStart(2, "0");
  const tagIndex = String(result.hashtags.length).padStart(2, "0");

  return (
    <article className="sheet result-sheet" aria-label="Release kit">
      <div className="sheet-strip">
        <span>Release sheet</span>
        <span>{kindLabel}</span>
      </div>
      <div className="sheet-body">
        <header className="result-head">
          <div className="result-heading">
            <p className="kicker">
              {kindLabel}
              {result.vibe ? ` / ${result.vibe}` : ""}
            </p>
            <h2 className="result-topic" title={result.topic}>
              {result.topic}
            </h2>
          </div>
          <div className="result-controls">
            {isDemo ? (
              <span className="tag tag-red">Demo copy</span>
            ) : (
              <span className="tag">AI · {result.provider}</span>
            )}
            <button
              type="button"
              className="mini-btn"
              onClick={onRegenerate}
              disabled={loading}
              aria-label="Regenerate — another take"
            >
              <RefreshIcon width={12} height={12} />
              <span>Another take</span>
            </button>
          </div>
        </header>

        {isDemo && (
          <p className="demo-note">
            <strong>Demo copy</strong>
            <span>
              No AI key is set on this server, so the sheet below is a sample assembled from your
              topic. Add a key from <code>.env.example</code> and redeploy for the real thing.
            </span>
          </p>
        )}

        <Block
          title="Titles"
          count={titleIndex}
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
                  title={
                    title.length > 70
                      ? "Over YouTube's 70-character title limit"
                      : `${title.length} characters`
                  }
                >
                  {title.length}
                </span>
                <CopyButton text={title} ariaLabel={`Copy title ${index + 1}: ${title}`} />
              </li>
            ))}
          </ol>
        </Block>

        <Block
          title="Description"
          action={<CopyButton text={result.description} ariaLabel="Copy description" />}
        >
          <div className="doc">{result.description}</div>
        </Block>

        <Block
          title="Hashtags"
          count={tagIndex}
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
          <Block title="Extras">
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
          <span className="footer-note">
            {isDemo ? "Sample copy — no key set" : `Drafted with ${result.provider}`}
          </span>
          <button type="button" className="kit-btn" onClick={onCopyKit}>
            <CopyIcon width={13} height={13} />
            Copy full kit
          </button>
        </footer>
      </div>
    </article>
  );
}
