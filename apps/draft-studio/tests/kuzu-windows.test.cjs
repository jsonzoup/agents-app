const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const kuzu = require("kuzu-wasm/nodejs");
(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "draft-kuzu-"));
  try {
    const db = new kuzu.Database(":memory:", 64 * 1024 * 1024, 1);
    await db.init();
    const connection = new kuzu.Connection(db); await connection.init();
    for (const query of ["CREATE NODE TABLE Entity(id STRING, name STRING, PRIMARY KEY(id))", "CREATE (:Entity {id:'one',name:'知识图谱'})"])
      await (await connection.query(query)).close();
    const result = await connection.query("MATCH (e:Entity) RETURN e.name AS name");
    assert.equal((await result.getAllObjects())[0].name, "知识图谱");
    await result.close(); await connection.close(); await db.close();
    console.log("Kuzu worker indexes and queries Chinese graph nodes in memory on Windows.");
  } finally { await kuzu.close(); await rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
