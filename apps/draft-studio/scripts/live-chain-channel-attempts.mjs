import {api,report,record} from './live-chain-api.mjs';
const id=report.topicArticleProjectId,session=report.topicArticleSessionId;
for(const channel of ['xiaohongshu','wechat','toutiao']) {
  await api('/projects/'+id+'/conversations/cancel',{});
  const before=await api('/projects/'+id);
  const selected=await api('/projects/'+id+'/channels/select',{channel,expectedRevision:before.project.revision,idempotencyKey:'live-v16-channel:'+channel});
  if(selected.conversation.sessionId!==session)throw Error('Session mismatch');
  const baseline=(await api('/projects/'+id+'/reviews')).total;
  await api('/projects/'+id+'/conversations/messages',{text:'继续真实渠道验收。此前article已停止且未交付，不再尝试恢复它。本轮当前渠道为'+channel+'。围绕同一冻结简报，独立写当前渠道版本，正文450—700字（不含空白）；保存工具已返回真实字数，约550字留余量。只讲官方自述的规模、Scion源码管理/Antique审查工具、七人五个月和不适合一般用途的边界。不要展开合并队列、全局锁、费用比较、其他企业效果，不补造定义或因果，不预设读者焦虑。给一个明确标为作者建议的判断问题即可；自然通俗，渠道化表达。实际加载技能、保存正文与创作卡、独立文本审校，按报告最小修复并复检，通过才delivery_save纯文字包。保留当前渠道真实审校额度，不问用户重启额度，不复用旧报告，不生成图片视频，不对外发布。失败按规则停下并说明。',idempotencyKey:'live-v16-channel-write:'+channel});
  console.log('ADMITTED',channel);
  const deadline=Date.now()+8*60000;let outcome;
  while(Date.now()<deadline){await new Promise(r=>setTimeout(r,15000));
    const [p,rs,ds,cs]=await Promise.all([api('/projects/'+id),api('/projects/'+id+'/reviews'),api('/projects/'+id+'/deliveries'),api('/projects/'+id+'/conversations/capabilities')]);
    console.log(channel,p.project.revision,p.project.data.status,rs.total,cs.status);
    const delivery=ds.items.find(d=>d.data.channel===channel);
    if(delivery){outcome={status:'delivered',deliveryId:delivery.id,reportId:delivery.data.reportId};break;}
    if(rs.total>baseline&&cs.status==='idle'){outcome={status:'not_delivered',review:rs.items[0],revision:p.project.revision};break;}
  }
  await record('channel-real-attempt',{channel,projectId:id,sessionId:session,outcome:outcome??{status:'timeout'}});
}
