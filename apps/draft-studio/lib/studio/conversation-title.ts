import type {Conversation,StudioRepository} from './repository';
import {publicRequest} from './task-prompt';

const label=(value:unknown)=>typeof value==='string'?Array.from(value.replace(/\s+/g,' ').trim()).slice(0,60).join(''):'';
/** Prefer the native DSH title; older sessions use their first human request.
 * Reading history never loads an Agent or spends a model request. */
export function conversationTitle(repo:StudioRepository,chat:Conversation):string {
 const native=repo.db.prepare("SELECT json_extract(data,'$.data.title') title FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='session/title' ORDER BY seq DESC LIMIT 1").get(chat.id) as {title?:string}|undefined;
 if(label(native?.title))return label(native?.title);
 const row=repo.db.prepare("SELECT data FROM studio_records WHERE kind='intent' AND json_extract(data,'$.conversation.id')=? AND coalesce(json_extract(data,'$.source'),'user')='user' ORDER BY created_at,id LIMIT 1").get(chat.id) as {data:string}|undefined;
 if(row){const intent=JSON.parse(row.data) as {text:string;message?:{id:string}};const title=label(publicRequest(repo,chat.id,intent.message?.id??'',intent.text));if(title)return title;}
 const first=repo.db.prepare("SELECT data FROM studio_events WHERE conversation_id=? AND kind='harness.event' AND json_extract(data,'$.type')='user/message' AND json_extract(data,'$.data.source.kind')='user' ORDER BY seq LIMIT 1").get(chat.id) as {data:string}|undefined;
 if(first){const event=JSON.parse(first.data) as {data:{id:string;content:{type:string;text?:string}[]}};const title=label(publicRequest(repo,chat.id,event.data.id,event.data.content.filter(b=>b.type==='text').map(b=>b.text??'').join(' ')));if(title)return title;}
 return '新对话';
}
