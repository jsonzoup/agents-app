import {api,report,record} from './live-chain-api.mjs';
const id=report.v17RegressionProjectId,session=report.v17RegressionSessionId;
async function idle(){for(let n=0;n<60;n++){const c=await api('/projects/'+id+'/conversations/capabilities');if(c.status==='idle')return;await new Promise(r=>setTimeout(r,2000));}throw Error('Writer did not settle');}
for(const channel of ['wechat','toutiao']){
 await idle();const p=await api('/projects/'+id);await api('/projects/'+id+'/channels/select',{channel,expectedRevision:p.project.revision,idempotencyKey:'live-v18:final-select:'+channel});
 await api('/projects/'+id+'/conversations/messages',{text:'新的任务：当前渠道'+channel+'，只创作此渠道，不切回旧渠道。旧任务已交付；旧Job通知不能撤销这条新任务。请复用同一冻结证据写450—700字的新渠道短文章，自然通俗准确，官方自述/数字日期/适用边界保留，不虚构体验，不展开复杂机制，不要求逐项罗列证据。实际加载技能，保存正文和创作卡，独立文本审校、最小修复复检，零问题才delivery_save当前渠道纯文字包。无需批准，不生成图片视频、不对外发布、不重置预算。',idempotencyKey:'live-v18:final-write:'+channel});
 let outcome;for(let n=0;n<40;n++){await new Promise(r=>setTimeout(r,12000));const p=await api('/projects/'+id),ds=await api('/projects/'+id+'/deliveries');console.log(channel,p.project.revision,p.project.data.status);const d=ds.items.find(d=>d.data.channel===channel);if(d){outcome={status:'delivered',deliveryId:d.id,reportId:d.data.reportId};break;}const c=await api('/projects/'+id+'/conversations/capabilities');if(c.status==='idle'){outcome={status:'not_delivered',revision:p.project.revision};break;}}
 await record('v18-same-project-final-channel',{channel,projectId:id,sessionId:session,outcome:outcome??{status:'timeout'}});
}
