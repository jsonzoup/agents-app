type Feedback = {
  failureReasons?: string[];
  repairPlan?: {dimension:string;quote:string;reason:string;action:string;acceptance:string}[];
  error?: {message?:string;first?:{code:string;message:string}};
};
export default function ReviewFeedback({feedback}: {feedback:Feedback}) {
  return <div>{feedback.failureReasons?.map((reason,i)=><p key={i}>{reason}</p>)}{feedback.error?.first&&<details><summary>最初的提交错误 · {feedback.error.first.code}</summary><p>{feedback.error.first.message}</p></details>}{!!feedback.repairPlan?.length&&<div><h4>下一稿修改重点</h4>{feedback.repairPlan.map((item,i)=><section key={i}><strong>{i+1}. {({value:'读者价值',depth:'思考深度',clarity:'清晰组织',engagement:'阅读投入',reliability:'事实依据'} as Record<string,string>)[item.dimension]??item.dimension}</strong><blockquote>{item.quote}</blockquote><p>不足：{item.reason}</p><p>修改：{item.action}</p><p>验收：{item.acceptance}</p></section>)}</div>}</div>;
}
