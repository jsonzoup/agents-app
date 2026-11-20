import {test,expect,spyOn} from 'bun:test';
import {parseVoiceEvents,readVoiceEvents,requestVoice,voiceCues,voiceSrt,downloadVoice} from '../server/video-voice';
const word={text:'证据',begin_index:0,end_index:2,begin_time:80,end_time:400};
const event=o=>'event:result\r\n'+JSON.stringify(o,null,2).split('\n').map(line=>'data:'+line).join('\r\n')+'\r\n\r\n';
test('completed synthesis returns without waiting for EOF or issuing another paid POST',async()=>{
 const payload=event({request_id:'fixture',output:{sentence:{words:[word]}}})+event({output:{finish_reason:'stop',audio:{url:'https://example.com/voice.wav'}}});
 let cancelled=false;
 const bytes=new TextEncoder().encode(payload);
 let index=0;
 const stream=new ReadableStream({pull(controller){if(index<bytes.length)controller.enqueue(bytes.slice(index,index+=1));},cancel(){cancelled=true;}});
 const fetchMock=spyOn(globalThis,'fetch').mockResolvedValue(new Response(stream));
 try{
  const result=await requestVoice('测试',{apiKey:'fixture',url:'https://example.com',model:'test',voice:'test',rate:1});
  expect(result.words).toEqual([word]);expect(result.requestId).toBe('fixture');
  expect(fetchMock).toHaveBeenCalledTimes(1);expect(cancelled).toBe(true);
 }finally{fetchMock.mockRestore();}
},2000);
test('streaming parser rejects incomplete, erroneous and oversized results',async()=>{
 await expect(readVoiceEvents(new Response(event({output:{sentence:{words:[word]}}})))).rejects.toThrow('不完整');
 await expect(readVoiceEvents(new Response(event({code:'InvalidApiKey'})))).rejects.toThrow('InvalidApiKey');
 await expect(readVoiceEvents(new Response('too large'),2)).rejects.toThrow('大小限制');
 const invalid=event({output:{sentence:{words:[word,{...word,begin_index:3,begin_time:0,end_time:40}]}}})+event({output:{finish_reason:'stop',audio:{url:'https://example.com'}}});
 await expect(readVoiceEvents(new Response(invalid))).rejects.toThrow('回退');
});
test('multiline SSE deduplicates timestamps and requires completed audio',()=>{
 const sentence={index:0,words:[word]};
 const data=event({output:{sentence}})+event({output:{sentence}})+event({output:{finish_reason:'stop',audio:{url:'https://example.com/audio.wav'}}});
 expect(parseVoiceEvents(data).words).toEqual([word]);
 expect(()=>parseVoiceEvents(event({output:{sentence}}))).toThrow('不完整');
 expect(()=>parseVoiceEvents(event({code:'InvalidApiKey'}))).toThrow('InvalidApiKey');
 expect(()=>parseVoiceEvents(event({output:{sentence:{index:0,words:[{...word,end_time:0}]}}}))).toThrow('时间戳无效');
});
test('captions use actual word times plus the cover and scene offsets',()=>{
 const cues=voiceCues([word,{...word,text:'需要核对。',begin_time:500,end_time:1300,begin_index:2,end_index:7}],1);
 expect(cues).toEqual([{text:'证据需要核对。',start:1.08,end:2.3}]);
 expect(voiceSrt(cues)).toContain('00:00:01,080 --> 00:00:02,300');
});

test('punctuation prefixed to the next spoken word closes the preceding cue',()=>{
 const cues=voiceCues([
  {...word,text:'整理不等于核实',begin_time:80,end_time:1400},
  {...word,text:'。但回答',begin_time:1600,end_time:2200},
  {...word,text:'需要判断。',begin_time:2300,end_time:3300}
 ],1);
 expect(cues).toEqual([{text:'整理不等于核实。',start:1.08,end:2.4},{text:'但回答需要判断。',start:2.6,end:4.3}]);
});

test('audio download retries a transient socket once over TLS, without provider credentials or synthesis',async()=>{
 const wav=Buffer.alloc(44);wav.write('RIFF',0);wav.write('WAVE',8);
 const calls=[];
 const fetchMock=spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
  calls.push({url:String(url),init});
  if(calls.length===1)throw new TypeError('fetch failed',{cause:Object.assign(new Error('socket reset'),{code:'ECONNRESET'})});
  return new Response(wav);
 });
 try{
  expect(await downloadVoice({url:'http://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio.wav?Signature=fixture'})).toEqual(wav);
  expect(calls).toHaveLength(2);
  expect(calls.every(c=>c.url.startsWith('https://')&&!c.init.headers&&!c.init.method)).toBe(true);
  await expect(downloadVoice({url:'https://example.com/audio.wav'})).rejects.toThrow('可信');
  expect(calls).toHaveLength(2);
 }finally{fetchMock.mockRestore();}
});
