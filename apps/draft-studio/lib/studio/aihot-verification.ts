import { z } from 'zod';
import { aihotCategories, type AIHotConnection, type AIHotCategoryCheck } from './aihot-categories';
import { aihotEndpoint, aihotQuerySchema, aihotRequest, callAIHot } from './aihot';
import { StudioError, type StudioRepository } from './repository';
import type { SourceFeed } from './sources';

const responseSchema = z.object({
  query: z.object({ mode: z.literal('all'), category: z.string(), window: z.literal('7d') }),
  items: z.array(z.object({ title: z.string().trim().min(1), category: z.string(),
    links: z.object({ aihot: z.string().url(), original: z.string().url() }),
    source: z.object({ name: z.string().trim().min(1) }), publishedAt: z.string().datetime(),
  })).min(1),
});

/** Real requests through the same adapter/schema used by Xiao Mo. Empty or
 * mismatched categories are failures, never a successful HTTP-only check. */
export async function checkAIHotCategories(signal: AbortSignal, call = callAIHot): Promise<AIHotConnection> {
  const categories: AIHotCategoryCheck[] = [];
  // Two independent calls at a time keep the public service load bounded.
  for(let offset=0; offset<aihotCategories.length; offset+=2) {
    const results=await Promise.all(aihotCategories.slice(offset,offset+2).map(async item => {
      const started=Date.now(), checkedAt=new Date().toISOString();
      try {
        const request=aihotRequest(aihotQuerySchema.parse({questionId:'connection-check',action:'latest',category:item.id,mode:'all',window:'7d',limit:3}));
        const data=responseSchema.parse(await call(request,signal));
        if(data.query.category!==item.id||data.items.some(entry=>entry.category!==item.id))throw new Error('返回内容与请求分类不一致。');
        if(data.items.some(entry=>new URL(entry.links.aihot).origin!=='https://aihot.news'||!['http:','https:'].includes(new URL(entry.links.original).protocol)))throw new Error('返回条目缺少有效的发现或原文链接。');
        const first=data.items[0];
        return {category:item.id,label:item.label,status:'passed' as const,checkedAt,elapsedMs:Date.now()-started,count:data.items.length,sample:{title:first.title,url:first.links.aihot,originalUrl:first.links.original,source:first.source.name,publishedAt:first.publishedAt}};
      }catch(error){signal.throwIfAborted();return {category:item.id,label:item.label,status:'failed' as const,checkedAt,elapsedMs:Date.now()-started,count:0,reason:error instanceof StudioError?error.message:error instanceof z.ZodError?'返回内容缺少有效的分类、条目、来源、原文链接或发布时间。':error instanceof Error?error.message:'分类读取失败。'};}
    }));
    categories.push(...results);
  }
  signal.throwIfAborted();
  return {endpoint:aihotEndpoint,status:categories.every(item=>item.status==='passed')?'connected':'degraded',checkedAt:new Date().toISOString(),categories};
}

export async function verifyAIHotConnection(repo: StudioRepository, signal: AbortSignal, call = callAIHot) {
  repo.assertActive('source_feed','aihot');
  const before=repo.get<SourceFeed>('source_feed','aihot');
  if(!before)throw new StudioError('NOT_FOUND','请先载入 AIHot 知识源。',404);
  const connection=await checkAIHotCategories(signal,call);
  return repo.transaction(()=>{
    repo.assertActive('source_feed','aihot');
    const current=repo.get<SourceFeed>('source_feed','aihot');
    if(!current||current.revision!==before.revision)throw new StudioError('VERSION_CONFLICT','检测期间信源已修改，请重新检查。');
    const old=repo.get('source_connection','aihot');
    repo.put('source_connection','aihot',connection,old?.revision??0);
    // Connected is a discovery capability, never proof of an archived full text.
    repo.put<SourceFeed>('source_feed','aihot',{...current.data,status:connection.status,discoveryOnly:true,enabled:false,
      reason:connection.status==='connected'?'教程、产品、行业、论文、模型、观点六类已逐类实测；通过官方 MCP 按需读取，重要事实继续核对原文。':'部分分类检测失败，查看逐类结果；其他检索渠道仍可使用。'},current.revision);
    return connection;
  });
}
