export const wechatFooter = `谢谢你读到这里！
世界变化得太快了，我们不必追上每一条消息，但总有一些问题，值得停下来想一想。如果文章给了你一点启发，欢迎点赞、收藏，也可以分享给朋友，一起聊聊。你的想法，我也想听，欢迎在评论区告诉我~`;

export const toutiaoFooter = `感谢读到这里！
这个话题还有很多值得讨论的地方。如果你有不同的观察或想法，欢迎在评论区聊聊；觉得文章有帮助，也欢迎点赞、收藏，分享给关心这个问题的朋友。`;
export const defaultChannelFooters = { wechat: wechatFooter, toutiao: toutiaoFooter };
export type ChannelFooters = typeof defaultChannelFooters;

export function wechatArticleBody(body: string, footer = wechatFooter) {
  const text = body.trimEnd();
  return !text || !footer.trim() || text.includes(footer) ? text : `${text}\n\n---\n\n${footer}`;
}
