import type { StudioRepository } from "./repository";
import type { ContentSeries, SeriesEpisode } from "./series";

export type ProjectSeries = { id: string; title: string; sequence: number; chapter?: string };

/** Read only the episode's identity, never its research or prior articles. */
export function projectSeries(repo: StudioRepository, projectId: string): ProjectSeries | null {
  const link = repo.get<{ seriesId: string; episodeId: string }>("series_project", projectId);
  const episode = link && repo.get<SeriesEpisode>("series_episode", link.data.episodeId)?.data;
  if (!episode || episode.projectId !== projectId || episode.seriesId !== link?.data.seriesId) return null;
  const series = repo.get<ContentSeries>("series", episode.seriesId)?.data;
  let frozen: { title?: string; mode?: string } = {};
  try { frozen = JSON.parse(episode.context) ?? {}; } catch { /* Older episodes may lack a snapshot. */ }
  const title = series?.title || frozen.title;
  if (!title) return null;
  return {
    id: episode.seriesId, title, sequence: episode.sequence,
    ...((frozen.mode ?? series?.mode) === "outline" && episode.chapter ? { chapter: episode.chapter } : {}),
  };
}
