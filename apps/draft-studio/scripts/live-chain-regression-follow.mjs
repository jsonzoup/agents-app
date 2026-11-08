import {api,report,record} from './live-chain-api.mjs';
const id=report.v17RegressionProjectId,session=report.v17RegressionSessionId;
for(const channel of ['article','xiaohongshu']){
 if(channel!=='article'){
  const p=await api('/projects/'+id);const s=await api('/projects/'+id+'/channels/select',{channel,expectedRevision:p.project.revision,idempotencyKey:'live-v17-regression:select:'+channel});if(s.conversation.sessionId!==session)throw Error('Session changed');
  await api('/projects/'+id+'/conversations/messages',{text:'同题改写成小红书版本，正文450—700字。当前渠道xiaohongshu。保持数字日期及归属和边界准确，直接复用冻结证据。不沿用上一渠道的旧审校偏好，短文无需列完全部证据。给普通读者清楚自然的一点收获；可以少量分段和小标题，不编造亲历或效果，不展开复杂机制。实际加载技能，保存正文与创作卡，独立文本审校、最小修复复检；无问题才delivery_save纯文字包，不生成图片视频，不对外发布、不重置预算。',idempotencyKey:'live-v17-regression:write:'+channel});
 }
 let result;const deadline=Date.now()+8*60000;
 while(Date.now()<deadline){const [p,ds,rs,c]=await Promise.all([api('/projects/'+id),api('/projects/'+id+'/deliveries'),api('/projects/'+id+'/reviews'),api('/projects/'+id+'/conversations/capabilities')]);console.log(channel,p.project.revision,p.project.data.status,c.status);
 const d=ds.items.find(x=>x.data.channel===channel);if(d){result={status:'delivered',deliveryId:d.id,reportId:d.data.reportId};break;}
 if(c.status==='idle'&&rs.total){result={status:'not_delivered',revision:p.project.revision,review:rs.items[0]};break;}await new Promise(r=>setTimeout(r,15000));}
 await record('v17-regression-result',{channel,projectId:id,sessionId:session,outcome:result??{status:'timeout'}});
}
