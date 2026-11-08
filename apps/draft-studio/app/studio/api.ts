let token: string | undefined;
export async function studioRequest<T = unknown>(path: string, init?: RequestInit): Promise<T> {
  if (init?.method && init.method !== "GET" && !token) token = (await (await fetch("/api/studio/session")).json()).token;
  const response = await fetch(`/api/studio${path}`, { ...init, headers: { "content-type": "application/json", ...(token ? { "x-draft-studio-token": token } : {}), ...init?.headers } });
  const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "操作失败。"); return data;
}
export const post = <T = unknown>(path: string, body: unknown) => studioRequest<T>(path, { method: "POST", body: JSON.stringify(body) });
