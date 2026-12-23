import { ideaResultSchema, type IdeaResult } from "./schema";

/**
 * Models sometimes wrap JSON in code fences or add a sentence before/after.
 * Pull out the first balanced JSON object and parse it.
 */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  if (start === -1) throw new Error("The model did not return JSON.");

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return JSON.parse(cleaned.slice(start, i + 1));
      }
    }
  }
  throw new Error("The model returned incomplete JSON.");
}

export function parseIdeaResult(text: string): IdeaResult {
  const raw = extractJson(text);
  return ideaResultSchema.parse(raw);
}

function cleanLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripWrappingQuotes(value: string): string {
  return value.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
}

export function normalizeHashtag(value: string): string {
  const body = value
    .trim()
    .replace(/^#+/, "")
    .replace(/[^\p{L}\p{N}_]/gu, "");
  return body ? `#${body}` : "";
}

export function normalizeIdeaResult(result: IdeaResult): IdeaResult {
  const seenTitles = new Set<string>();
  const titles = result.titles
    .map((t) => stripWrappingQuotes(cleanLine(t)))
    .filter((t) => {
      if (!t) return false;
      const key = t.toLowerCase();
      if (seenTitles.has(key)) return false;
      seenTitles.add(key);
      return true;
    })
    .slice(0, 8);

  const seenTags = new Set<string>();
  const hashtags = result.hashtags
    .map(normalizeHashtag)
    .filter((tag) => {
      if (!tag || tag === "#") return false;
      const key = tag.toLowerCase();
      if (seenTags.has(key)) return false;
      seenTags.add(key);
      return true;
    })
    .slice(0, 20);

  const description = result.description
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return {
    titles: titles.length >= 3 ? titles : result.titles.map(cleanLine).filter(Boolean).slice(0, 8),
    description,
    hashtags: hashtags.length >= 3 ? hashtags : ["#newmusic", "#musicvideo", "#indieartist"],
    thumbnailIdea: cleanLine(result.thumbnailIdea ?? ""),
    pinnedComment: cleanLine(result.pinnedComment ?? ""),
  };
}
