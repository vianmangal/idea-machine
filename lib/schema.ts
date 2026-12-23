import { z } from "zod";

export const KINDS = ["song", "film"] as const;
export type Kind = (typeof KINDS)[number];

/** Request body accepted by POST /api/generate */
export const generateRequestSchema = z.object({
  topic: z
    .string()
    .trim()
    .min(2, "Give me a topic with at least 2 characters.")
    .max(400, "Keep the topic under 400 characters."),
  kind: z.enum(KINDS).default("song"),
  vibe: z.string().trim().max(80).optional().default(""),
  variation: z.number().int().min(0).max(9999).optional().default(0),
});
export type GenerateRequest = z.infer<typeof generateRequestSchema>;

/** Raw shape we ask the model to return. Loose on purpose, then normalised. */
export const ideaResultSchema = z.object({
  titles: z.array(z.string()).min(3).max(12),
  description: z.string().min(1),
  hashtags: z.array(z.string()).min(3).max(40),
  thumbnailIdea: z.string().optional().default(""),
  pinnedComment: z.string().optional().default(""),
});
export type IdeaResult = z.infer<typeof ideaResultSchema>;

export type GenerateResponse = {
  source: "ai" | "demo";
  provider: string;
  kind: Kind;
  topic: string;
  vibe: string;
  titles: string[];
  description: string;
  hashtags: string[];
  thumbnailIdea: string;
  pinnedComment: string;
};

export type ApiError = { error: string };
