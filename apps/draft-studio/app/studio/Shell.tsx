"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect, useRef, type ReactNode } from "react";
import { studioRequest } from "./api";
import { Home, Layers, FileText, BookOpen, Settings, PanelLeftClose, ChartNoAxesCombined } from "lucide-react";
import "./studio.css";
import "./knowledge-wiki.css";
const links = [["/studio", "小墨工作台", Home], ["/topics", "选题池", Layers], ["/projects", "作品", FileText], ["/knowledge", "知识库", BookOpen], ["/analytics", "数据分析", ChartNoAxesCombined], ["/settings", "设置", Settings]] as const;
type Capabilities = { tools: { name: string; description: string }[]; skills: { name: string; description: string }[]; knowledge: { status: string; semanticAvailable?: boolean }; providers: Record<string, { configured: boolean; model: string }>; dependencies: { name: string; available: boolean; reason?: string }[]; checkedAt: string };
export default function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname(), [collapsed, setCollapsed] = useState(false), [intro, setIntro] = useState(false);
  const [capabilities, setCapabilities] = useState<Capabilities>(), [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!intro) return;
    let active = true; dialog.current?.showModal(); setError(""); setCapabilities(undefined);
    void studioRequest<Capabilities>("/capabilities").then(value => { if (active) setCapabilities(value); }).catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [intro]);
  return <div className={`ds-shell ${collapsed ? "ds-collapsed" : ""}`}>
    <aside className="ds-nav"><Link href="/studio" className="ds-brand" aria-label="熵衍之墨 · Draft Studio"><img src="/brand/mark.svg" width={34} height={34} alt=""/><span>熵衍之墨<small>Draft Studio</small></span></Link>
      <nav aria-label="主要导航">{links.map(([href, label, Icon]) => <Link title={label} aria-current={pathname === href || pathname.startsWith(href + "/") ? "page" : undefined} key={href} href={href}><Icon size={19}/><span>{label}</span></Link>)}</nav>
      <div className="ds-nav-bottom"><button onClick={() => setIntro(true)}><span className="ds-avatar">墨</span><span>认识小墨</span></button><button onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "展开导航" : "折叠导航"}><PanelLeftClose size={18}/><span>折叠导航</span></button></div>
    </aside><main className="ds-main">{children}</main>
    {intro && <dialog ref={dialog} aria-label="认识小墨" className="ds-intro" onCancel={() => setIntro(false)} onClose={() => setIntro(false)} onClick={event => { if (event.target === dialog.current) { const rect = dialog.current.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setIntro(false); } }}><button autoFocus className="ds-close" onClick={() => setIntro(false)}>关闭</button><span className="ds-avatar ds-avatar-large">墨</span><h2>小墨，你的研究与创作伙伴</h2><p>从原文中找依据，在不同观点间追问，再把值得讨论的判断写清楚。</p>{error && <p className="ds-error" role="alert">{error}</p>}{!capabilities && !error && <p role="status">正在发现实际工具与技能…</p>}{capabilities && <><p>当前发现 {capabilities.tools.length} 个工具、{capabilities.skills.length} 个技能。</p><details><summary>小墨可以使用的工具</summary><ul>{capabilities.tools.map(tool => <li key={tool.name}><strong>{tool.name}</strong><p>{tool.description}</p></li>)}</ul></details><details><summary>创作与审校技能</summary><ul>{capabilities.skills.map(skill => <li key={skill.name}><strong>{skill.name}</strong><p>{skill.description}</p></li>)}</ul></details><p>文本、图片、检索和检查服务：{Object.values(capabilities.providers).filter(provider => provider.configured).length}/{Object.keys(capabilities.providers).length} 已配置凭据；知识引擎 {capabilities.knowledge.status}。</p><ul>{capabilities.dependencies.map(item => <li key={item.name}>{item.name} · {item.available ? "已检测到" : "暂不可用"}{item.reason && <small> · {item.reason}</small>}</li>)}</ul><small>工具发现与凭据配置不代表真实生成验收。听音尚未验证，完整视频检查仍待完成。</small></>}<p><Link href="/projects">开始一篇作品 →</Link></p></dialog>}
  </div>;
}
