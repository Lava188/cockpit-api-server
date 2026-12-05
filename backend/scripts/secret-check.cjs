// Checks candidate files against local known secrets without printing matches.
const fs=require('node:fs/promises');
const {join}=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const dotenv=require('dotenv');
const root=join(__dirname,'../..');
async function candidateFiles(){
  const {stdout}=await promisify(execFile)('git',['ls-files','--cached','--others','--exclude-standard','-z'],{cwd:root,maxBuffer:8*1024*1024,windowsHide:true});
  const candidates=[...new Set(stdout.split('\0').filter(Boolean))];
  // During an unstaged move Git still lists the removed old paths.
  return (await Promise.all(candidates.map(async name=>{
    try { await fs.access(join(root,name)); return name; }
    catch(error) { if(error.code==='ENOENT')return null; throw error; }
  }))).filter(Boolean);
}
async function checkFiles(base,files){
  const secrets=[],shortSecrets=[];
  for(const name of ['.env','.env.admin']){
    let env;try{env=dotenv.parse(await fs.readFile(join(root,name),'utf8'));}catch(e){if(e.code==='ENOENT')continue;throw e;}
    for(const [key,value] of Object.entries(env))if(/SECRET|PASSWORD|API_KEY|DATABASE.*URL|^TELEGRAM_BOT_TOKEN$/.test(key)&&value.length>=8){
      if(value.length>=12)secrets.push(value);else shortSecrets.push({key,value});
      try{const u=new URL(value);if(u.password)secrets.push(decodeURIComponent(u.password));}catch{}
    }
  }
  const findings=[];
  for(const name of files){
    const bytes=await fs.readFile(join(base,name));const text=bytes.toString('utf8');
    if(secrets.some(v=>v.length>=8&&(text.includes(v)||text.includes(JSON.stringify(v).slice(1,-1)))))findings.push({file:name,kind:'known local secret'});
    // Short legacy local credentials can equal common PostgreSQL identifiers.
    // Detect explicit assignments without flagging every mention of the database.
    for(const {key,value} of shortSecrets){
      const escaped=value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
      if(new RegExp(key+'["\\\']?\\s*[:=]\\s*["\\\']?'+escaped+'(?:["\\\']|\\s|$)','m').test(text))findings.push({file:name,kind:'short credential assignment'});
    }
    if(/-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/.test(text))findings.push({file:name,kind:'private key'});
    if(/\bgw_[A-Za-z0-9_-]{43}\b/.test(text))findings.push({file:name,kind:'raw gateway key'});
    if(/\b\d{5,20}:[A-Za-z0-9_-]{30,}\b/.test(text))findings.push({file:name,kind:'Telegram bot token shape'});
    if(/AGE-SECRET-KEY-1[0-9A-Z]{20,}/.test(text)||/eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/.test(text))findings.push({file:name,kind:'private age identity or JWT-shaped token'});
  }
  if(findings.length){console.error(JSON.stringify({status:'FAIL',findings}));throw new Error('Secret scan failed');}
  return files.length;
}
module.exports={candidateFiles,checkFiles};
if(require.main===module)(async()=>{const files=await candidateFiles();const count=await checkFiles(root,files);console.log('Secret check PASS: '+count+' candidate files; ignored secrets/evidence are excluded. Review unfamiliar credentials manually before committing.');})().catch(()=>{process.exitCode=1;});
