# 保存契约

所有对象严格校验，未知字段会拒绝。version 固定 editorial-v2。宿主元数据 contentRevision/contentHash/evidenceHash/stale 由工具添加，不放进 value。保存区块参数统一为 {value,expectedRevision,expectedContentRevision,idempotencyKey}，新建区块 expectedRevision=0。

证据对象：{documentId,documentVersion,paragraphId,quote,start?,end?,page?}。quote须逐字来自归档段落。创作、视频、审校引用属于当前冻结研究包；研究交接中的引用同时列入supports/refutes，不能引用未绑定的新文档。

## research_save.brief.editorial

{version,scopeReason,horizontal:[{alternative,difference,evidence:[]}],vertical:[{stage,change,evidence:[]}],findings:[{claim,nature,evidence:[],boundary}],counterPosition,decisionChange,unresolved:[]}

nature: public_verified / user_firsthand / inference / simulation。前两者必须提供原文证据，不能仅凭自称就认作亲历；官方自述明确归属，不写成独立复现。横向或纵向确实不适用时数组可空，scopeReason解释原因；unresolved只记录影响本判断的缺口。其余brief原有完整必填字段仍需提供，首次不可缺省。旧brief不会自动补值。

## creative_brief_save.value

{version,reader,question,valuePromise,judgment,humanSituation,opening,understandingChange,counterPosition,emotionalBasis,emotionalMovement:[{quote,feeling,reason}],ending,identity,firsthandEvidence:[],titlePromises:[{angle,text,promise,fulfillmentQuote,evidence:[],boundary}],selectedTitle,surfacePromises:[{surface,quote,promise,fulfillmentQuote}],evidence:[]}

identity: analyst / explainer / participant；participant须有用户真实亲历依据：firsthandEvidence逐字引用须在研究交接findings中标记user_firsthand，并包含在作者表达中由用户确认的范例原文里。titlePromises恰好三项，angle分别change/question/judgment，selectedTitle等于其中一个text及作品title。fulfillmentQuote须逐字来自当前body。emotionalMovement的quote须来自当前body，可以为空；不可为了表格编造情绪。

surface: shortTitle/summary/shortBody/cover/videoHook。已保存shortTitle/summary/shortBody每项必须核对，quote为完整字段文本，fulfillmentQuote为body原句。若生成封面/视频，事先明确cover/videoHook的承诺；视频hook与卡片对应quote一致。evidence至少一条；其他引用数组可空但不可编造。

## video_script_save.value

{version,hook,promise,articleConnection,ending,scenes:[{id,narration,duration,knowledgeGap,learning,visualPurpose,visual,subtitle,emotionalReason,evidence:[]}]}

2—12幕，ID唯一且仅字母数字连字符，duration为正秒数。hook须与创作卡videoHook一致；叙事平静时emotionalReason说明保持克制的原因。narration不等于subtitle，字幕只保留必要理解线索，不把整篇文章堆上屏。voice_generate_submit的口播必须与对应narration逐字一致；真实时长依执行回执。scene_save继续使用当前storyboard/manimgl渲染契约，不把此脚本当场景代码。

## review_result_submit

{status,issues:[],observations:[{dimension,quote,assessment,evidence:[]}]}

status: passed/failed/incomplete。observations覆盖judgment/reader_value/title_promise/emotion/voice/narrative六项；quote来自冻结作品真实连续原句，assessment具体说明判断及依据。观察可认可平静表达；无实质问题就不要凭偏好列issue。不得自由文本JSON替代工具提交。

## 作者表达与反馈

editorial_voice_save: {value:{stance,readerRelationship,preferred:[],avoid:[],examples:[{text,reason,authorship:"user_confirmed"}]},expectedRevision}。只保存用户提供或确认的信息，不自动模仿卡兹克口头禅。

editorial_feedback_save: {value:{projectRevision,channel,url?,recordedAt,source,period,metrics:{impressions?,reads?,completions?,shares?,saves?},readerQuotes:[{quote,context}],authorReflection,nextExperiment},idempotencyKey}。
source: manual_platform/reader_message/author_observation；recordedAt ISO日期时间。指标仅真实非负整数；未知不填，readerQuotes匿名处理。平台、观察窗口、作品版本一起保存。缺乏展示量不能计算点击率；平台指标口径不同不能混比；单条变化不能证明因果。
