export function seriesContentInstructions(mode: unknown) {
  return mode === 'ongoing'
    ? '当前为无大纲的持续主题系列（mode=ongoing）。每篇作品必须独立成篇，读者无需读过其他期即可完整理解。历史仅用于内部选题去重、识别已覆盖问题及寻找新证据，不能作为跨期叙述或事实依据。标题、摘要、长短正文、贴图文案、封面文案和视频口播均不得引用本系列其他期内容，不写“上一期讲过”“前几期提到”“接着上期”“下期再讲”或引导读者先读某期；不沿用需要前文才能理解的例子、术语或结论。必要背景和概念须在本文内解释完整。新进展直接说明事件、时间与新增证据，和历史的差异只作内部选题判断，不在成品中对照旧期。系列归属和期数由页面展示，不强行写入文章。此模式规则优先于旧任务上下文中笼统的系列承接、回顾及预告要求。'
    : '当前为有大纲的系列（mode=outline）。按冻结大纲和本期策划安排前置解释、范围及上下承接；只引用实际已交付且核实过的历史内容，不把规划当作已经讲过的事实。';
}

/** Apply current presentation rules to old frozen snapshots without rewriting
 * user data. A series switched to ongoing may still carry an old outline. */
export function seriesContentContext<T extends { mode?: unknown }>(context: T): T & {
  contentInstructions: string; historyPurpose: 'deduplication_only' | 'continuity_and_deduplication';
} {
  const result = { ...context,
    ...(context.mode === 'ongoing' ? {
      outline: [], outlineTotal: 0,
      prerequisites: [], materials: [], materialGaps: [],
    } : {}),
    contentInstructions: seriesContentInstructions(context.mode),
    historyPurpose: context.mode === 'ongoing' ? 'deduplication_only' as const : 'continuity_and_deduplication' as const,
  };
  if (context.mode === 'ongoing') for (const key of ['outlineStatus', 'planRevision', 'rationale', 'episodePlan']) Reflect.deleteProperty(result, key);
  return result;
}
