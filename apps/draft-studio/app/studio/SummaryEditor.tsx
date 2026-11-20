"use client";
import CopyContentButton from "./CopyContentButton";
export default function SummaryEditor({value,disabled,onChange}:{value:string;disabled?:boolean;onChange:(value:string)=>void}) {
  const count=Array.from(value).length,invalid=count>0&&(count<90||count>100);
  return <div className="ds-short-title"><div className="ds-summary-heading"><label htmlFor="ds-summary">摘要</label><CopyContentButton text={value} label="复制摘要" icon/></div><textarea id="ds-summary" aria-label="摘要" value={value} rows={4} disabled={disabled} placeholder="90～100字，概括核心观点、依据与必要边界" onChange={event=>onChange(event.target.value)}/><small role={invalid?"alert":undefined}>{count} 字 · 要求90～100字（含标点、空格、换行，可留空）</small></div>;
}
