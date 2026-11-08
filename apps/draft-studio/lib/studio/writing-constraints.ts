/** Deliberately narrow parser for explicit Arabic-number Chinese length
 * requirements. Unrecognised/ambiguous prose stays with the independent
 * reviewer; it never invents a target or silently rewrites a user's request. */
export function explicitLengthRequirement(requirements: { intentId: string; text: string }[]) {
  let result: { min?: number; max: number; intentId: string; source: string } | undefined;
  for (const requirement of requirements) {
    const pattern = /(?:约\s*)?(\d{2,5})\s*[–—~～\-至到]\s*(\d{2,5})\s*字|(?:不超过|最多|至多|上限(?:为)?|控制在)\s*(\d{2,5})\s*字|(?:至少|不少于)\s*(\d{2,5})\s*字/g;
    for (const match of requirement.text.matchAll(pattern)) {
      // A replacement instruction often quotes the superseded range after
      // the new one. That historical mention must not become the new limit.
      // Keep the scope within this clause; a later explicit edit still wins.
      const prefix = requirement.text.slice(0, match.index).split(/[，,。；;\n]/).at(-1) ?? "";
      if (/(?:覆盖|替代|取代|取消|废除|不再(?:按|采用|使用)?)(?:此前|之前|原先|原来|旧的?|原)?(?:的)?(?:篇幅|正文|字数|要求|限制|范围|约|为|是|[:：\s])*$/u.test(prefix)
        || /(?:此前|之前|原先|原来|旧)(?:的)?(?:篇幅|正文|字数|要求|限制|范围|约|为|是|[:：\s])*$/u.test(prefix)) continue;
      // Minimum-only instructions do not specify a maximum. Avoid changing a
      // previous upper bound when this parser cannot represent the full edit.
      if (match[4]) continue;
      const min = match[1] ? Number(match[1]) : undefined, max = Number(match[2] ?? match[3]);
      if (max > 0 && (!min || min <= max)) result = { min, max, intentId: requirement.intentId, source: match[0] };
    }
  }
  return result;
}

export const bodyCharacterCount = (body: string) => Array.from(body.replace(/\s/g, "")).length;
