param([Parameter(Mandatory=$true)][ValidatePattern('^\.next-[a-z0-9-]+$')][string]$Build)
$ErrorActionPreference='Stop'
$appDirectory=Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $appDirectory "$Build\BUILD_ID"))) { throw 'The selected production build is missing.' }
$listener=Get-NetTCPConnection -LocalPort 8794 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($listener) {
  $serviceProcess=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener.OwningProcess)"
  if ($serviceProcess.CommandLine -notmatch 'next start -H 127.0.0.1 -p 8794') { throw 'Port 8794 is owned by a different application.' }
  $taskOffset=0
  do {
    $tasks=Invoke-RestMethod "http://127.0.0.1:8794/api/studio/tasks?limit=100&offset=$taskOffset"
    if ($tasks.items | Where-Object { $_.status -in @('running','queued') -or ($_.ownerType -eq 'project' -and $_.status -eq 'waiting') }) { Write-Host 'Task inventory reports activity; verify native agents and durable admissions before stopping.' }
    $taskOffset+=@($tasks.items).Count
    if ($taskOffset -lt $tasks.total -and @($tasks.items).Count -eq 0) { throw 'Task inventory incomplete; restart deferred.' }
  } while ($taskOffset -lt $tasks.total)
  foreach($jobState in @('queued','running','waiting','cancelling')) {
    $jobPage=Invoke-RestMethod "http://127.0.0.1:8794/api/studio/jobs?status=$jobState&limit=1"
    if($jobPage.total -gt 0){throw "Background jobs are active ($jobState); restart deferred."}
  }
  $env:DRAFT_RESTART_PID=[string]$listener.OwningProcess
  @'
const pid=Number(process.env.DRAFT_RESTART_PID); process._debugProcess(pid);
let targets;for(let n=0;n<30;n++){try{targets=await(await fetch('http://127.0.0.1:9229/json/list')).json();break;}catch{await new Promise(r=>setTimeout(r,100));}}
const target=targets?.find(t=>t.type==='node');if(!target)throw new Error('Graceful shutdown target unavailable');
const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});
const result=new Promise((r,j)=>{const timer=setTimeout(()=>j(new Error('Graceful shutdown timed out')),55000);ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id===1){clearTimeout(timer);r(m)}}});
ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:'(async()=>{if(process.pid!=='+pid+')throw new Error("Inspector process mismatch");const s=globalThis.__studioService;if(s){const r=s.runtime?await s.runtime:null;if(r?.ctx.agents.list().some(a=>a.status!=="idle"))throw new Error("An agent is still active");if(s.repo.db.prepare("SELECT 1 FROM studio_records WHERE kind=\'intent\' AND json_extract(data,\'$.state\') IN (\'queued\',\'dispatching\',\'running\') LIMIT 1").get())throw new Error("An intent is still active");if(s.repo.db.prepare("SELECT 1 FROM studio_records WHERE kind=\'job\' AND json_extract(data,\'$.state\') IN (\'queued\',\'running\',\'waiting\',\'cancelling\') LIMIT 1").get())throw new Error("A job is still active");await s.close();}return {closed:!s||s.shutdownPhase==="closed"};})()',awaitPromise:true,returnByValue:true}}));
const response=await result;ws.close();if(!response.result?.result?.value?.closed)throw new Error('Host did not close');console.log('Session and job checkpoints saved; host closed.');
'@ | node --input-type=module
  if ($LASTEXITCODE -ne 0) { throw 'Graceful shutdown failed; existing service retained.' }
  Stop-Process -Id $listener.OwningProcess
}
$env:DRAFT_STUDIO_DIST_DIR=$Build
$env:PORT='8794'
$env:NEXT_TELEMETRY_DISABLED='1'
$stamp=Get-Date -Format 'yyyyMMdd-HHmmss'
$stdout=Join-Path $appDirectory "$Build\service-$stamp.stdout.log"
$stderr=Join-Path $appDirectory "$Build\service-$stamp.stderr.log"
$process=Start-Process -FilePath (Get-Command node).Source -ArgumentList @('node_modules/next/dist/bin/next','start','-H','127.0.0.1','-p','8794') -WorkingDirectory $appDirectory -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
[pscustomobject]@{ProcessId=$process.Id;Build=$Build;Stdout=$stdout;Stderr=$stderr} | ConvertTo-Json
