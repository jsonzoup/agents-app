import {test,expect} from 'bun:test';import React from 'react';import {JSDOM} from 'jsdom';
const dom=new JSDOM('<html><body></body></html>');for(const key of ['window','document','navigator','HTMLElement','Element','Node','MutationObserver'])Object.defineProperty(globalThis,key,{value:(dom.window as any)[key],configurable:true});
(globalThis as any).IS_REACT_ACT_ENVIRONMENT=true;
const {render,fireEvent,cleanup}=await import('@testing-library/react');const {default:TextModelPreset}=await import('../app/settings/TextModelPreset');
test('model picker displays exact model names and clears credentials only on provider change',()=>{
 let patch:any;const ui=render(<TextModelPreset value={{model:'deepseek-chat',url:'https://api.deepseek.com',configured:true}} onChange={v=>patch=v}/>);
 try{fireEvent.change(ui.getByLabelText('文本生成模型'),{target:{value:'mimo-v2.6-flash'}});expect(patch).toMatchObject({model:'mimo-v2.6-flash',url:'https://token-plan-cn.xiaomimimo.com/v1',apiKey:'',clearKey:true});expect(ui.queryByText(/小米.*Plan|Xiaomi MiMo.*Plan|按量付费/)).toBeNull();}finally{cleanup();}
});
test('custom preset remains selectable and incomplete URLs do not crash the settings editor',()=>{
 const ui=render(<TextModelPreset value={{model:'mimo-v2.6-flash',url:'https://token-plan-cn.xiaomimimo.com/v1',configured:true}} onChange={()=>{}}/>);
 try{fireEvent.change(ui.getByLabelText('文本生成模型'),{target:{value:'custom'}});expect((ui.getByLabelText('文本生成模型') as HTMLSelectElement).value).toBe('custom');ui.rerender(<TextModelPreset value={{model:'custom',url:'https:',configured:false}} onChange={()=>{}}/>);expect(ui.getByLabelText('自定义模型名称')).toBeDefined();}finally{cleanup();}
});
test('switching MiMo models keeps the configured endpoint and key',()=>{
 let patch:any;const ui=render(<TextModelPreset value={{model:'mimo-v2.6-flash',url:'https://token-plan-cn.xiaomimimo.com/v1',configured:true}} onChange={v=>patch=v}/>);
 try{expect((ui.getByLabelText('文本生成模型') as HTMLSelectElement).selectedOptions[0].text).toBe('mimo-v2.6-flash');expect(ui.getByText(/1,048,576 tokens/)).toBeDefined();expect(ui.getByText(/131,072 tokens/)).toBeDefined();fireEvent.change(ui.getByLabelText('文本生成模型'),{target:{value:'mimo-v2.6-pro'}});expect(patch).toEqual({model:'mimo-v2.6-pro'});}finally{cleanup();}
});
