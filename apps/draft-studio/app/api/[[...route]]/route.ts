export const runtime="nodejs";
export const dynamic="force-dynamic";
function retired(){return Response.json({code:"LEGACY_WORKFLOW_RETIRED",error:"旧创作接口已停用，请使用新版工作台 /studio。"},{status:410,headers:{"Cache-Control":"no-store"}});}
export {retired as GET,retired as POST,retired as PUT,retired as PATCH,retired as DELETE,retired as OPTIONS,retired as HEAD};
