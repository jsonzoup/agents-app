"use client";
import { splitTopics } from "../../lib/studio/generation";
export default function TopicTags({ topics = [] }: { topics?: string[] }) {
  const tags = [...new Set(topics.flatMap(splitTopics))];
  if (!tags.length) return null;
  return <div className="ds-topic-tags" aria-label="发布话题">{tags.map(topic => <span key={topic}>#{topic}</span>)}</div>;
}
