import { normalizeIdeaResult } from "./normalize";
import type { GenerateRequest, IdeaResult } from "./schema";

const STOP_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "of", "to", "in", "on", "for", "with", "about", "from",
  "at", "by", "is", "are", "was", "were", "be", "been", "it", "its", "this", "that", "these",
  "those", "my", "your", "our", "their", "his", "her", "who", "what", "when", "where", "how",
  "i", "we", "you", "they", "he", "she", "as", "into", "over", "after", "before", "song", "film",
  "short", "music",
]);

const MINOR_WORDS = new Set([
  "a", "an", "the", "and", "or", "but", "at", "by", "for", "from", "in", "of", "on", "to", "with",
]);

function hashString(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotate<T>(items: T[], offset: number): T[] {
  if (items.length === 0) return items;
  const k = ((offset % items.length) + items.length) % items.length;
  return [...items.slice(k), ...items.slice(0, k)];
}

function titleCase(value: string): string {
  return value.replace(/\b[\p{L}]/gu, (c) => c.toUpperCase());
}

/** Title-case a phrase but keep small connecting words lowercase (unless first). */
function smartTitleCase(value: string): string {
  return value
    .split(" ")
    .map((word, index) => {
      if (!word) return word;
      const lower = word.toLowerCase();
      if (index > 0 && MINOR_WORDS.has(lower)) return lower;
      return lower.replace(/^[\p{L}]/u, (c) => c.toUpperCase());
    })
    .join(" ");
}

const TRAILING_CONNECTOR =
  /\s+(?:a|an|the|and|or|but|of|to|in|on|for|with|that|who|is|are|was|were|be|as|at|by|from|it|its|this|after|before|about)$/i;

function clip(value: string, max: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean.replace(/[.,;:!?-]+$/, "");
  const cut = clean.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  let head = (lastSpace > max * 0.55 ? cut.slice(0, lastSpace) : cut).replace(/[,;:.\s-]+$/, "");
  head = head.replace(TRAILING_CONNECTOR, "").replace(/[,;:.\s-]+$/, "");
  return `${head}…`;
}

export function buildDemoResult(input: GenerateRequest): IdeaResult {
  const topic = input.topic.replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  const kind = input.kind;
  const vibe = input.vibe.trim() || (kind === "song" ? "cinematic" : "atmospheric");
  const vibeCap = titleCase(vibe);

  const words = topic
    .toLowerCase()
    .split(/[^\p{L}\p{N}'-]+/u)
    .map((w) => w.replace(/^['-]+|['-]+$/g, ""))
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
  const keySource = words.slice(0, 3).join(" ") || topic;
  const key = smartTitleCase(keySource);
  const lower = topic.charAt(0).toLowerCase() + topic.slice(1);
  const topicProse = lower.length > 140 ? clip(lower, 140) : lower;
  const shortLower = clip(lower, 44);
  const shortTitle = clip(key, 44);

  const rng = mulberry32(hashString(`${topic}|${kind}|${vibe}|${input.variation}`));
  const offset = input.variation > 0 ? Math.floor(rng() * 6) + 1 : 0;

  const songTitles = [
    `${key} (Original Song)`,
    `I wrote a song about ${shortLower}`,
    `${key} — ${vibeCap} Original Music`,
    `A song for ${shortLower}`,
    `${key} | Official Audio`,
    `What "${shortTitle}" really feels like`,
  ];
  const filmTitles = [
    `${key} — A Short Film`,
    `Short Film | ${shortTitle}`,
    `A ${vibe.toLowerCase()} short film about ${shortLower}`,
    `Watch this ${vibe.toLowerCase()} short film: ${key}`,
    `${key} (Short Film)`,
    `Inside "${shortTitle}" — A Short Film`,
  ];

  const rawTitles = rotate(kind === "song" ? songTitles : filmTitles, offset).map((t) => clip(t, 70));
  const seen = new Set<string>();
  const titles = rawTitles.filter((t) => {
    const k = t.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (titles.length < 6) titles.push(clip(`${key} — New Release`, 70));

  const opening =
    kind === "song"
      ? `"${smartTitleCase(topic)}" is a ${vibe.toLowerCase()} original song about ${topicProse}.`
      : `"${smartTitleCase(topic)}" is a ${vibe.toLowerCase()} short film about ${topicProse}.`;

  const body =
    kind === "song"
      ? `Written, recorded and mixed as an independent release, it leans into a ${vibe.toLowerCase()} mood from the first note to the last. Headphones recommended — the quiet details are the point.`
      : `Shot and edited as an independent release, it leans into a ${vibe.toLowerCase()} mood from the first frame to the last. Every frame was composed to feel like a memory you half recognise.`;

  const description = [
    opening,
    "",
    body,
    "",
    "Credits",
    "[Artist] — vocals, writing, production",
    "[Director] — direction, edit, colour",
    "[Release date]",
    "[Streaming / watch link]",
    "",
    kind === "song"
      ? "Listen wherever you get your music, and subscribe for the next release."
      : "Watch the full short film now, and subscribe for the next one.",
  ].join("\n");

  const keywordTags = [
    ...new Set([
      ...words.filter((w) => w.length >= 3).slice(0, 3),
      ...vibe.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean),
    ]),
  ]
    .slice(0, 4)
    .map((w) => `#${w}`);

  const baseTags =
    kind === "song"
      ? ["#newmusic", "#originalmusic", "#indiesong", "#songwriter", "#musicrelease", "#independentartist", "#newrelease", "#musicvideo", "#unsignedartist", "#listennow"]
      : ["#shortfilm", "#indiefilm", "#filmmaking", "#shortfilms", "#independentfilm", "#cinema", "#filmmaker", "#newrelease", "#storytelling", "#watchnow"];

  const hashtags = [...new Set([...keywordTags, ...baseTags])].slice(0, 14);

  return normalizeIdeaResult({
    titles,
    description,
    hashtags,
    thumbnailIdea: `A single ${vibe.toLowerCase()} frame of ${shortLower}, with the title "${clip(key, 40)}" set small and sharp in the lower third.`,
    pinnedComment: `What does "${shortTitle}" make you think of? Tell me below.`,
  });
}
