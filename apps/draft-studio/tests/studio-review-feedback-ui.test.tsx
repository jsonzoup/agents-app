import {test,expect} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ReviewFeedback from '../app/studio/ReviewFeedback';

test('review feedback shows the failure, ordered repair actions, acceptance and original protocol error',()=>{
 const html=renderToStaticMarkup(<ReviewFeedback feedback={{failureReasons:['综合评分85，未达到90分门槛。'],repairPlan:[{dimension:'depth',quote:'局部效率不等于整体效率。',reason:'未解释中间环节。',action:'说明受制约的交付环节。',acceptance:'读者能复述瓶颈位置。'}],error:{first:{code:'INVALID_EVIDENCE',message:'引用标点不匹配。'}}}}/>);
 for(const text of ['未达到90分','下一稿修改重点','思考深度','说明受制约的交付环节','验收：','读者能复述瓶颈位置','最初的提交错误','INVALID_EVIDENCE','引用标点不匹配'])expect(html).toContain(text);
});
