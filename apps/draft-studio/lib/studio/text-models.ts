/** Official OpenAI-compatible endpoints. Presets never carry credentials. */
export const textModelPresets = {
 'xiaomimimo-tokenplan': { label: 'Xiaomi MiMo · Token Plan', model: 'mimo-v2.6-flash', url: 'https://token-plan-cn.xiaomimimo.com/v1' },
 xiaomimimo: { label: 'Xiaomi MiMo · 按量付费', model: 'mimo-v2.6-flash', url: 'https://api.xiaomimimo.com/v1' },
 deepseek: { label: 'DeepSeek', model: 'deepseek-chat', url: 'https://api.deepseek.com' },
} as const;
export const defaultTextModel = textModelPresets['xiaomimimo-tokenplan'];
/** Provider capacity is separate from the application's compaction policy. */
export function textModelLimits(model: string) {
 return /^mimo-v2\.6-(?:flash|pro|pro-ultraspeed)$/.test(model)
  ? { contextWindow: 1_048_576, maxOutputTokens: 131_072 }
  : { contextWindow: 65_536, maxOutputTokens: 8_192 };
}
function parseEndpoint(value: string) { try { return new URL(value); } catch { return undefined; } }
export function isMiMoEndpoint(url: string) {
 const host = parseEndpoint(url)?.hostname;
 return host === 'api.xiaomimimo.com' || host === 'token-plan-cn.xiaomimimo.com';
}
export function textModelPreset(url: string) {
 return Object.entries(textModelPresets).find(([, value]) => new URL(value.url).origin === parseEndpoint(url)?.origin)?.[0] ?? 'custom';
}
export function textEnvironmentKey(url: string) {
 return isMiMoEndpoint(url) ? process.env.MIMO_API_KEY ?? '' : parseEndpoint(url)?.hostname === 'api.deepseek.com' ? process.env.DEEPSEEK_API_KEY ?? '' : '';
}
