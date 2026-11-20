"use client";
import type { AIHotConnection } from '../../lib/studio/aihot-categories';
import { aihotCategories } from '../../lib/studio/aihot-categories';
import SourceStatus from './SourceStatus';

export default function AIHotSource({connection,busy,onCheck}: {connection?:AIHotConnection;busy:boolean;onCheck:()=>void}) {
  return <section className="ds-card" id="source-aihot"><div className="ds-heading"><div><h3>AIHot · AI 动态</h3><a href="https://aihot.news/all" target="_blank" rel="noreferrer">访问 AI 动态 ↗</a></div><SourceStatus status={connection?.status??'pending'} label={connection?.status==='connected'?'线索源 · 已接入':connection?.status==='degraded'?'部分分类需检查':'尚未检测连接'}/></div>
    <p>小墨通过官方 MCP 按问题读取六类动态，用于研究、选题、创作补研和知识整理。有价值的内容继续读取原始文章、论文或人物原帖，核实后入库。</p>
    <div className="ds-actions"><button disabled={busy} onClick={onCheck}>{busy?'正在逐类检测…':'重新检测六类连接'}</button>{connection&&<small>最近检测：{new Date(connection.checkedAt).toLocaleString('zh-CN')}</small>}</div>
    <div className="ds-table-scroll"><table><thead><tr><th>分类</th><th>检测结果</th><th>返回条目</th><th>实测样本</th></tr></thead><tbody>{aihotCategories.map(category=>{
      const check=connection?.categories.find(item=>item.category===category.id);
      return <tr key={category.id}><td>{category.label}</td><td><SourceStatus status={check?.status==='passed'?'connected':check?.status==='failed'?'failed':'pending'} label={check?.status==='passed'?'实测可用':check?.status==='failed'?'检测失败':'未检测'}/></td><td>{check?.count??'—'}</td><td>{check?.sample?<><a href={check.sample.url} target="_blank" rel="noreferrer">{check.sample.title}</a><br/><small>{check.sample.source} · <a href={check.sample.originalUrl} target="_blank" rel="noreferrer">查看原文 ↗</a></small></>:check?.reason??'等待检测'}</td></tr>;
    })}</tbody></table></div>
    <p className="ds-muted">这里显示的是最近一次真实请求结果。MCP 按需读取与全文定时采集分别管理；聚合摘要不直接作为已核实的原文依据。</p>
  </section>;
}
