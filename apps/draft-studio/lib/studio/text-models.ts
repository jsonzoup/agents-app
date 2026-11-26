/** Official OpenAI-compatible endpoints. Presets never carry credentials. */
export const textModelPresets = {
 bigmodel: { label: '智谱 GLM · Coding', model: 'glm-5.3-flash', url: 'https://open.bigmodel.cn/api/coding/paas/v4' },
 'xiaomimimo-tokenplan': { label: 'Xiaomi MiMo · Token Plan', model: 'mimo-v2.6-flash', url: 'https://token-plan-cn.xiaomimimo.com/v1' },
 xiaomimimo: { label: 'Xiaomi MiMo · 按量付费', model: 'mimo-v2.6-flash', url: 'https://api.xiaomimimo.com/v1' },
 deepseek: { label: 'DeepSeek', model: 'deepseek-chat', url: 'https://api.deepseek.com' },
} as const;
export const defaultTextModel = textModelPresets.bigmodel;
/** Provider capacity is separate from the application's compaction policy. */
export function knownTextModelLimits(model: string) {
 if (model === 'glm-5.3-flash') return { contextWindow: 512_000, maxOutputTokens: 8_192 };
 if (/^mimo-v2\.6-(?:flash|pro|pro-ultraspeed)$/.test(model)) return { contextWindow: 1_048_576, maxOutputTokens: 131_072 };
}
export function textModelLimits(model: string) {
 return knownTextModelLimits(model) ?? { contextWindow: 65_536, maxOutputTokens: 8_192 };
}
function parseEndpoint(value: string) { try { return new URL(value); } catch { return undefined; } }
/** Match a credential to its API base, never a model name or another host. */
export function credentialEndpoint(value: string) {
 const url=parseEndpoint(value);
 return url ? url.origin+url.pathname.replace(/\/(?:chat\/completions|responses)\/?$/,'').replace(/\/+$/,'') : value;
}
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
