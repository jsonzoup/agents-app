"use client";
import Link from "next/link";
import { ArrowRight } from "lucide-react";

export type TopicArticle = { id: string; title: string; updatedAt: string };
export default function TopicArticleAction({ articles, onCreate, creating = false }: { articles: TopicArticle[]; onCreate: () => void; creating?: boolean }) {
  if (articles.length === 1) return <Link className="ds-link-button" href={`/projects/${encodeURIComponent(articles[0].id)}`}>查看文章 <ArrowRight size={14}/></Link>;
  if (articles.length > 1) return <details className="ds-topic-articles"><summary>查看文章（{articles.length}）</summary><div>{articles.map(article => <Link key={article.id} href={`/projects/${encodeURIComponent(article.id)}`}>{article.title || "未命名作品"} <ArrowRight size={14}/></Link>)}</div></details>;
  return <button disabled={creating} onClick={onCreate}>{creating ? "正在创建…" : "从这个选题开始"} <ArrowRight size={14}/></button>;
}
