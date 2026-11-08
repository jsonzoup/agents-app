import { z } from "zod";
import type { StudioRepository } from "./repository";

export const reviewPolicySchema = z.object({ images: z.boolean().default(false), video: z.boolean().default(false) }).strict();
export function reviewPolicy(repo: StudioRepository) {
  return reviewPolicySchema.parse(repo.get("review_policy", "default")?.data ?? {});
}
