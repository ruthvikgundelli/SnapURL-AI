import { z } from "zod";

export const ANALYSIS_CATEGORIES = [
  "article",
  "documentation",
  "product",
  "video",
  "social",
  "tool",
  "news",
  "company",
  "other",
] as const;

export const SUMMARY_MAX_LENGTH = 600;
export const TOPICS_MAX = 5;
export const TOPIC_MAX_LENGTH = 40;

// Non-blank text without NUL, which PostgreSQL cannot store.
const boundedText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !value.includes("\0"));

// The analysis of one page. AI output is untrusted: extra fields are rejected.
export const analysisSchema = z.strictObject({
  summary: boundedText(SUMMARY_MAX_LENGTH),
  category: z.enum(ANALYSIS_CATEGORIES),
  topics: z.array(boundedText(TOPIC_MAX_LENGTH)).max(TOPICS_MAX),
});

export type Analysis = z.infer<typeof analysisSchema>;
