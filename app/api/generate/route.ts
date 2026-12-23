import { NextResponse, type NextRequest } from "next/server";
import { buildDemoResult } from "@/lib/demo";
import { normalizeIdeaResult, parseIdeaResult } from "@/lib/normalize";
import { SYSTEM_PROMPT, buildUserPrompt } from "@/lib/prompt";
import { ProviderError, generateText, providerLabel, resolveProvider } from "@/lib/providers";
import { generateRequestSchema, type GenerateResponse } from "@/lib/schema";

export const runtime = "nodejs";
export const maxDuration = 60;

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_REQUESTS = 12;

type Bucket = { count: number; resetAt: number };

const globalStore = globalThis as unknown as {
  __ideaMachineBuckets?: Map<string, Bucket>;
};
const buckets = (globalStore.__ideaMachineBuckets ??= new Map<string, Bucket>());

function clientIp(req: NextRequest): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip")?.trim() || "local";
}

function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  if (buckets.size > 5_000) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }
  const bucket = buckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return { allowed: true };
  }
  if (bucket.count >= RATE_MAX_REQUESTS) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)) };
  }
  bucket.count += 1;
  return { allowed: true };
}

function errorResponse(error: string, status: number, headers?: Record<string, string>) {
  return NextResponse.json(
    { error },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );
}

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return errorResponse("Send a JSON body with a topic.", 400);
  }

  const parsed = generateRequestSchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message ?? "That request doesn't look right.";
    return errorResponse(message, 422);
  }
  const input = parsed.data;

  const rate = checkRateLimit(clientIp(req));
  if (!rate.allowed) {
    return errorResponse(
      `You're going fast — try again in ${rate.retryAfterSec}s.`,
      429,
      { "Retry-After": String(rate.retryAfterSec ?? 60) },
    );
  }

  let provider: ReturnType<typeof resolveProvider>;
  try {
    provider = resolveProvider();
  } catch (err) {
    if (err instanceof ProviderError) return errorResponse(err.message, err.status);
    throw err;
  }

  if (!provider) {
    const demo = buildDemoResult(input);
    const response: GenerateResponse = {
      source: "demo",
      provider: "demo",
      kind: input.kind,
      topic: input.topic,
      vibe: input.vibe,
      ...demo,
    };
    return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
  }

  const system = SYSTEM_PROMPT;
  const user = buildUserPrompt(input);

  let raw: string;
  try {
    raw = await generateText(provider, system, user);
  } catch (err) {
    if (err instanceof ProviderError) {
      console.error(`[idea-machine] ${provider} error:`, err.message);
      return errorResponse(err.message, err.status);
    }
    console.error("[idea-machine] unexpected provider error:", err);
    return errorResponse("Something went wrong talking to the AI provider. Try again.", 502);
  }

  let result;
  try {
    result = parseIdeaResult(raw);
  } catch {
    // One retry: models occasionally ignore the "JSON only" instruction.
    try {
      const retryRaw = await generateText(
        provider,
        system,
        `${user}\n\nIMPORTANT: Your previous reply was not a valid JSON object matching the required shape. Reply with ONLY the JSON object this time.`,
      );
      result = parseIdeaResult(retryRaw);
    } catch (err) {
      if (err instanceof ProviderError) {
        console.error(`[idea-machine] ${provider} retry error:`, err.message);
        return errorResponse(err.message, err.status);
      }
      console.error("[idea-machine] could not parse model output:", err);
      return errorResponse("The AI sent back something we couldn't read. Hit regenerate and try again.", 502);
    }
  }

  const response: GenerateResponse = {
    source: "ai",
    provider: providerLabel(provider),
    kind: input.kind,
    topic: input.topic,
    vibe: input.vibe,
    ...normalizeIdeaResult(result),
  };
  return NextResponse.json(response, { headers: { "Cache-Control": "no-store" } });
}
