"use client";
import CopyContentButton from "./CopyContentButton";
export default function SummaryEditor({value,disabled,onChange}:{value:string;disabled?:boolean;onChange:(value:string)=>void}) {
  const count=Array.from(value).length,invalid=count>0&&(count<90||count>100);
  return <label className="ds-short-title">摘要<textarea aria-label="摘要" value={value} rows={4} disabled={disabled} placeholder="90～100字，概括核心观点、依据与必要边界" onChange={event=>onChange(event.target.value)}/><small role={invalid?"alert":undefined}>{count} 字 · 要求90～100字（含标点、空格、换行，可留空）</small><CopyContentButton text={value} label="复制摘要"/></label>;
}
