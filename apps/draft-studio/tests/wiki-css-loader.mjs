// Node UI tests have no bundler. Leave CSS rendering to production browser QA.
export async function load(url, context, nextLoad) {
  if (url.endsWith(".css")) return { format: "module", shortCircuit: true, source: "export default new Proxy({}, {get:(_,key)=>String(key)});" };
  return nextLoad(url, context);
}
