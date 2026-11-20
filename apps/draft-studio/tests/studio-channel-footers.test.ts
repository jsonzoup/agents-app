import { expect, test } from "bun:test";
import { defaultChannelFooters, wechatArticleBody } from "../lib/studio/wechat-footer";

test("channel footers are distinct, configurable, and never duplicated", () => {
  expect(defaultChannelFooters.toutiao).not.toBe(defaultChannelFooters.wechat);
  expect(wechatArticleBody("正文", "自定义结尾")).toBe("正文\n\n---\n\n自定义结尾");
  expect(wechatArticleBody("正文\n\n自定义结尾", "自定义结尾")).toBe("正文\n\n自定义结尾");
  expect(wechatArticleBody("正文", " ")).toBe("正文");
  expect(wechatArticleBody("", "结尾")).toBe("");
});
