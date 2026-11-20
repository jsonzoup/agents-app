import { writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import path from 'node:path';
import { StudioRepository } from '../lib/studio/repository';
import { checkAIHotCategories, verifyAIHotConnection } from '../lib/studio/aihot-verification';

const apply=process.argv.includes('--apply');
const repo=apply?new StudioRepository(path.join(process.env.DRAFT_STUDIO_HOME||path.join(homedir(),'xhs-home'),'db/workspace.sqlite')):undefined;
try {
  const signal=AbortSignal.timeout(70000);
  const result=repo?await verifyAIHotConnection(repo,signal):await checkAIHotCategories(signal);
  const output=path.join(tmpdir(),'draft-studio-aihot-six-category-verification.json');
  await writeFile(output,JSON.stringify(result,null,2));
  console.log(JSON.stringify({persisted:apply,output,...result},null,2));
  if(result.status!=='connected')process.exitCode=1;
}finally{repo?.close();}
