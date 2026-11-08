import { test, expect } from "bun:test";
import { generationSchema, generationInstructions } from "../lib/studio/generation";
test("preview channels share one production plan and reject removed coarse outputs", () => {
 const selection=generationSchema.parse({channels:["wechat","toutiao","douyin","channels"],outputs:["title","text","rich_article","cards","video_landscape","video_portrait"]});
 expect(selection.channels).toHaveLength(4);
 const instructions=generationInstructions(selection);expect(instructions).toContain("composition_save");expect(instructions).toContain("orientation=landscape");
 for(const output of ["content","images","video"])expect(()=>generationSchema.parse({channels:["article"],outputs:[output]})).toThrow();
});
