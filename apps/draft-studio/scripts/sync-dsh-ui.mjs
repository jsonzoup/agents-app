import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import ts from 'typescript'; import cp from 'node:child_process';
const upstream=path.resolve('../../deepseek-harness'); const out=path.resolve('lib/dsh-ui/vendor');
const entries=[
'packages/client/ui-theme/src/styles/base.css','packages/client/ui-theme/src/styles/corner-shape.css','packages/client/ui-theme/src/styles/focus.css','packages/client/ui-theme/src/styles/scrollbar.css','packages/client/ui-theme/src/styles/gradient-shadow-text.css','packages/client/ui-theme/src/styles/shiki.css',
'packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css',
'packages/client/ui-tool/src/client/tool/toolviews/todo-row.tsx',
'packages/client/ui-theme/src/styles/design-platform.css',
'packages/client/ui-chat/src/client/chat/ChatView.tsx','packages/client/ui-chat/src/client/chat/ChatFlow.tsx','packages/client/ui-chat/src/client/chat/AssistantNodeView.tsx','packages/client/ui-chat/src/client/chat/MessageItem.tsx','packages/client/ui-chat/src/client/chat/TurnProcessNodeView.tsx','packages/client/ui-chat/src/client/chat/UserContent.tsx','packages/client/ui-chat/src/client/chat/ReasoningContent.tsx','packages/client/ui-chat/src/client/chat/use-disclosure.ts','packages/client/ui-chat/src/client/chat/use-turn-data.ts','packages/client/ui-chat/src/client/chat/flow-motion.ts','packages/client/ui-chat/src/client/stores.ts','packages/client/ui-chat/src/client/presentation-policy.ts','packages/client/ui-chat/src/client/conversation-nodes/register.ts','packages/client/ui-chat/src/client/locale.ts',
'packages/client/ui-conversation/src/client/conversation/assembler.ts','packages/client/ui-conversation/src/client/contract/system-prompt.ts','packages/client/ui-conversation/src/client/contract/request-inspection.ts','packages/client/ui-conversation/src/client/conversation/event-registry.ts','packages/client/ui-conversation/src/client/conversation/view-registry.ts','packages/client/ui-conversation/src/client/conversation/group-registry.ts','packages/client/ui-conversation/src/client/skeleton/TodoPanel.tsx','packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx','packages/client/ui-conversation/src/client/locales.ts',
'packages/client/ui-conversation/src/client/skeleton/InputBar.tsx','packages/client/ui-conversation/src/client/input/facade.ts',
'packages/client/ui-tool/src/client/tool/ToolCallTree.tsx','packages/client/ui-tool/src/client/tool/toolviews/ask-question-row.tsx','packages/client/ui-user-questions/src/client/QuestionComposer.tsx','packages/client/ui-user-questions/src/client/contract/slots.ts','packages/client/ui-user-questions/src/client/draft-store.ts','packages/client/ui-user-questions/src/client/locales.ts'];
const done=new Set(), manifest=[];
function copy(file){ if(done.has(file))return; done.add(file); const src=path.join(upstream,file); const dest=path.join(out,file.replace(/\.(tsx?|jsx?)$/,'.js')); fs.mkdirSync(path.dirname(dest),{recursive:true});
 const bytes=fs.readFileSync(src); manifest.push({path:file,sha256:crypto.createHash('sha256').update(bytes).digest('hex')});
 if(!/\.[jt]sx?$/.test(file)){fs.writeFileSync(dest,bytes); if(file.endsWith('.css')) for(const match of bytes.toString().matchAll(/url\(['"]?(\.\/?[^)'"\s]+)['"]?\)/g)){const dep=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[1]));if(fs.existsSync(path.join(upstream,dep)))copy(dep);} return;}
 let text=ts.transpileModule(bytes.toString(),{fileName:file,compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 text=text.replace(/(from\s*|import\s*|import\()(['"])([^'"]+)\2/g,(all,prefix,quote,spec)=>{
 let dep; if(spec.startsWith('.')){dep=path.posix.normalize(path.posix.join(path.posix.dirname(file),spec)); if(!fs.existsSync(path.join(upstream,dep)))return all;}
 else if(spec==='@deepseek-ai/dsh-token-meter/client')dep='packages/llm/token-meter/src/turn-usage.ts';
 else return all;
 copy(dep); let relative=path.posix.relative(path.posix.dirname(file),dep).replace(/\.[jt]sx?$/,'.js'); if(!relative.startsWith('.'))relative='./'+relative; return prefix+quote+relative+quote;
 });
 // CSS assets are not JS imports.
 if(file.endsWith('.module.css'))throw new Error(file);
 fs.writeFileSync(dest,text);
 for(const match of bytes.toString().matchAll(/url\(['"]?(\.\/?[^)'"\s]+)['"]?\)/g)){const dep=path.posix.normalize(path.posix.join(path.posix.dirname(file),match[1]));if(fs.existsSync(path.join(upstream,dep)))copy(dep);}
}
entries.forEach(copy); fs.copyFileSync(path.join(upstream,'LICENSE'),path.join(out,'LICENSE'));
fs.writeFileSync(path.join(out,'PROVENANCE.json'),JSON.stringify({repository:'https://github.com/deepseek-ai/deepseek-harness',revision:cp.execFileSync('git',['-C',upstream,'rev-parse','HEAD'],{encoding:'utf8'}).trim(),version:'0.2.1-rc.5',transforms:['TypeScript type erasure using application TypeScript','Local runtime import paths rewritten to .js','token-meter/client points to upstream pure turn-usage module; no web-loader'],files:manifest},null,2));
console.log('Reused upstream modules:',done.size);

