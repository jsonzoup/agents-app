/** MiMo rejects JS Unicode property escapes in tool JSON Schema patterns.
 * Wire schemas are advisory; original Zod schemas still validate every tool
 * execution. Do not mutate DSH's authoritative schema/header or user data. */
export function miMoToolSchema(value:unknown):unknown {
 if(Array.isArray(value))return value.map(miMoToolSchema);
 if(!value||typeof value!=='object')return value;
 const schema=value as Record<string,unknown>,result:Record<string,unknown>={};
 for(const [key,child] of Object.entries(schema)){
  // Property names are arbitrary: only schema keywords can be transformed.
  if(['properties','patternProperties','$defs','definitions','dependentSchemas'].includes(key)&&child&&typeof child==='object'&&!Array.isArray(child)){
   result[key]=Object.fromEntries(Object.entries(child).map(([name,definition])=>[name,miMoToolSchema(definition)]));
  }else if(key==='pattern'&&typeof child==='string'&&/\\[pP]\{/.test(child)){
   result.description=[typeof schema.description==='string'?schema.description:'','字符格式由工具执行端严格校验。'].filter(Boolean).join(' ');
  }else if(['items','additionalProperties','additionalItems','contains','not','if','then','else','propertyNames','allOf','anyOf','oneOf','prefixItems'].includes(key))result[key]=miMoToolSchema(child);
  else if(key!=='description'||result.description===undefined)result[key]=structuredClone(child);
 }
 return result;
}
