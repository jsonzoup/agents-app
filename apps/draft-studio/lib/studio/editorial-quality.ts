/** Shared editorial guidance applies even when a Home skill was customized. */
export const editorialQualityInstructions = `以读者读完是否真正获得理解为目标，不用固定故事模板或禁词表。写前明确文章核心问题、可复述的判断和证据范围：逐项区分来源说法、观察、推断，核查从个案到趋势、相关到因果、承诺到结果的每个连接；考虑最强替代解释，关键连接缺失则补研、收窄或明确未知，不靠“这是推断”补足证据。不同题材自行选择结构：核查聚焦来源和未知，机制说明主体及传导，商业分析解释成本收益，教程提供可跟随的具体例子；不强制每篇套故事、反转、三个建议或升华。写作时让每个主要段落回答读者此刻的问题并增加事实、解释或必要反方；合并重复限定，解释抽象词背后的主体和动作。标题或正文承诺复算、比较、判断依据等，必须实际交付，不能靠创作卡中的兑现声明代替正文。结尾回答问题或保留真正未知，不强行上方法课。尊重用户确认的声音范例，不虚构经历。初稿保存前进行一次有界编辑通读：集中修正影响理解的重复、论证跳跃、承诺落空和最影响阅读的结构问题；不要反复优化措辞。独立审校只将事实错误、实质误导、明确理解障碍或用户要求未兑现列为必须修复；可选编辑意见放入对应观察，说明原句、读者影响和可行方向，不因个人风格偏好反复重写。审校后的事实与实质问题仍须在既有修复预算内解决，不通过不冒充通过。`;

export const narrativeStrategies = `按素材和用户要求灵活选择或组合叙事方法：解释型以具体疑问引出概念、例子和机制；分析型围绕冲突选择、证据、反方与代价形成有边界判断；故事型仅用有依据的人、处境和行动推动理解；教程型让读者循序完成真实例子；观点随笔型以独立见解和真实细节建立共鸣。读者兴趣来自问题、发现、语言节奏与清晰收获，不强制新闻口吻、戏剧冲突、人物故事、个人亲历或固定句式。用户明确风格优先，作者范例只指导表达不提供事实。`;

/** Surface a narrow potential repair accident to the reviewer, not an automatic
 * rewrite or a verdict: deliberate repetition and translated quotes exist. */
export function repeatedQuoteCandidates(fields: Record<string, string | undefined>) {
  const found: { field: string; quote: string; repeated: string }[] = [];
  for (const [field, text] of Object.entries(fields)) {
    for (const match of (text ?? '').matchAll(/[“"]([^”"\n]+)[”"]/gu)) {
      const duplicate = match[1].match(/([\u4e00-\u9fff]{5,20})\1/u);
      if (duplicate) found.push({ field, quote: duplicate[0], repeated: duplicate[1] });
      if (found.length >= 10) return found;
    }
  }
  return found;
}
