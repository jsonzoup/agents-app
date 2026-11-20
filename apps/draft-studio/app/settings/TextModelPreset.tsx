"use client";
import {useEffect,useRef,useState} from 'react';
import {credentialEndpoint,textModelPresets, isMiMoEndpoint, textModelLimits} from '../../lib/studio/text-models';
type Provider = {model:string;url:string;apiKey?:string;clearKey?:boolean;configured:boolean;savedKeyEndpoints?:string[]};
export default function TextModelPreset({value,onChange}:{value:Provider;onChange:(patch:Partial<Provider>)=>void}) {
 const [custom,setCustom]=useState(false);
 const drafts=useRef<Record<string,Partial<Provider>>>({});
 useEffect(()=>{drafts.current={};},[value.savedKeyEndpoints]);
 const models=['glm-5.3-flash','mimo-v2.6-flash','mimo-v2.6-pro','deepseek-chat','deepseek-reasoner'];
 return <><label>模型<select aria-label="文本生成模型" value={custom?'custom':models.includes(value.model)?value.model:'custom'} onChange={event=>{
  setCustom(event.target.value==='custom');
  if(event.target.value==='custom')return;
  const model=event.target.value,mimo=model.startsWith('mimo-'),glm=model.startsWith('glm-');
  const target=glm?textModelPresets.bigmodel:mimo?textModelPresets['xiaomimimo-tokenplan']:textModelPresets.deepseek;
  const sameProvider=mimo?isMiMoEndpoint(value.url):credentialEndpoint(value.url)===credentialEndpoint(target.url);
  drafts.current[credentialEndpoint(value.url)]={apiKey:value.apiKey,clearKey:value.clearKey};
  const draft=drafts.current[credentialEndpoint(target.url)];
  onChange({model,...(sameProvider?{}:{url:target.url,apiKey:draft?.apiKey??'',clearKey:draft?.clearKey??false,configured:!draft?.clearKey&&Boolean(draft?.apiKey||value.savedKeyEndpoints?.includes(credentialEndpoint(target.url)))})});
 }}><option value="glm-5.3-flash">glm-5.3-flash</option><option value="mimo-v2.6-flash">mimo-v2.6-flash</option><option value="mimo-v2.6-pro">mimo-v2.6-pro</option><option value="deepseek-chat">deepseek-chat</option><option value="deepseek-reasoner">deepseek-reasoner</option><option value="custom">{models.includes(value.model)?'自定义模型':value.model||'自定义模型'}</option></select></label>
 {(custom||!models.includes(value.model))&&<label>模型名称<input aria-label="自定义模型名称" value={value.model} onChange={event=>onChange({model:event.target.value})}/></label>}
 <small>用于小墨对话、探索研究、知识源识别、文章创作、文本审校和上下文压缩。保存后，已有对话在下一次空闲的新任务使用新模型；执行中的任务保留原配置。</small>
 <small>各服务地址的密钥分别保存在本机服务端，切换模型后可恢复；密钥框留空保留，只有勾选“明确清除此密钥”才删除。</small>
 {isMiMoEndpoint(value.url)&&<small>当前模型：{value.model}。上下文 {textModelLimits(value.model).contextWindow.toLocaleString()} tokens，最大输出 {textModelLimits(value.model).maxOutputTokens.toLocaleString()} tokens；提前压缩以控制成本，短回答会正常提前结束。关闭深度思考以缩短日常任务耗时。</small>}</>;
}
