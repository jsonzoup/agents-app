import {test,expect} from 'bun:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {StudioRepository} from '../lib/studio/repository';
import {conversationTitle} from '../lib/studio/conversation-title';

test('history uses native title then first user request, ignores job messages and never uses dates',async()=>{
 const home=await mkdtemp(path.join(tmpdir(),'studio-chat-title-')),repo=new StudioRepository(path.join(home,'db.sqlite'));
 try{
  const c=repo.conversation('project','p');expect(conversationTitle(repo,c)).toBe('新对话');
  repo.put('intent','job',{conversation:c,source:'job',text:'内部工作提示'},0);
  repo.put('intent','user',{conversation:c,source:'user',text:'研究 AI\n 工具的实际用途'},0);
  expect(conversationTitle(repo,c)).toBe('研究 AI 工具的实际用途');
  repo.append(c.id,'harness.event',{type:'session/title',data:{title:'AI 工具研究'}});
  expect(conversationTitle(repo,c)).toBe('AI 工具研究');
  const next=repo.newConversation('project','p');expect(conversationTitle(repo,next)).toBe('新对话');
  repo.append(next.id,'harness.event',{type:'user/message',data:{id:'legacy',source:{kind:'user'},content:[{type:'text',text:'核对视频口播'}]}});
  expect(conversationTitle(repo,next)).toBe('核对视频口播');
  expect(repo.events(c.id)).toHaveLength(1);
 }finally{repo.close();await rm(home,{recursive:true,force:true});}
});
