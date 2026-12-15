const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {candidateFiles,checkFiles}=require('./secret-check.cjs');
const {verifyRelease}=require('./verify-release.cjs');
const run=promisify(execFile),root=path.join(__dirname,'..');
const repositoryRoot=path.join(root,'..');
async function walk(base,prefix=''){
  const result=[];for(const e of await fs.readdir(path.join(base,prefix),{withFileTypes:true})){
    const relative=path.posix.join(prefix,e.name);if(e.isSymbolicLink())throw new Error('Symlink in release inputs');
    if(e.isDirectory())result.push(...await walk(base,relative));else if(e.isFile())result.push(relative);
  }return result.sort();
}
async function main(){
  const inputs=await candidateFiles();await checkFiles(repositoryRoot,inputs);
  const source={};for(const file of inputs)source[file]=createHash('sha256').update(await fs.readFile(path.join(repositoryRoot,file))).digest('hex');
  const outputRoot=path.resolve(root,'release');await fs.mkdir(outputRoot,{recursive:true});
  const staging=path.join(outputRoot,'stage-'+randomUUID());await fs.mkdir(staging);
  try{
    for(const file of ['package.json','package-lock.json'])await fs.copyFile(path.join(root,file),path.join(staging,file));
    // An extracted runtime kit is self-contained, unlike the two-app checkout.
    const packagePath=path.join(staging,'package.json');
    const packageJson=JSON.parse(await fs.readFile(packagePath,'utf8'));
    for(const name of ['migrate','bootstrap','revoke'])packageJson.scripts[name]=packageJson.scripts[name].replace('../.env.admin','.env.admin');
    await fs.writeFile(packagePath,JSON.stringify(packageJson,null,2)+'\n');
    for(const dir of ['dist','migrations','storefront'])await fs.cp(path.join(root,dir),path.join(staging,dir),{recursive:true,dereference:false});
    await fs.mkdir(path.join(staging,'deploy'));
    for(const file of ['STAGING.md','READINESS.md','release.sh','install-node-arm64.sh','gateway.service.example','mock.service.example','mock-upstream.cjs','check-staging.cjs','mock-runtime.env.example','runtime.env.example'])
      await fs.copyFile(path.join(root,'deploy',file),path.join(staging,'deploy',file));
    await fs.mkdir(path.join(staging,'scripts'));
    for(const name of ['check-runtime.cjs','verify-release.cjs','staging-smoke.cjs'])await fs.copyFile(path.join(root,'scripts',name),path.join(staging,'scripts',name));
    // Runtime-client smoke is shipped above; privileged/local test runners stay on Windows.
    const files=await walk(staging);await checkFiles(staging,files);
    const content={};for(const file of files)content[file]=createHash('sha256').update(await fs.readFile(path.join(staging,file))).digest('hex');
    const manifest={node:process.version,source,content,dependencyInstall:'npm ci --omit=dev --ignore-scripts',note:'Content hashes are reproducible; tar container metadata may vary by platform. Review and commit the source before deployment.'};
    const serialized=JSON.stringify(manifest,null,2)+'\n';
    const id=createHash('sha256').update(serialized).digest('hex').slice(0,16);
    await fs.writeFile(path.join(staging,'release-manifest.json'),serialized);
    verifyRelease(staging);
    const artifact=path.join(outputRoot,'gateway-'+id+'.tar.gz');
    // Exclusive creation: never replace a previously issued release or checksum.
    const {stdout:archive}=await run('tar',['-czf','-','-C',staging,'.'],{windowsHide:true,encoding:'buffer',maxBuffer:16*1024*1024});
    const hash=createHash('sha256').update(archive).digest('hex');
    try{await fs.access(artifact+'.sha256');throw new Error('Checksum already exists');}catch(error){if(error.code!=='ENOENT')throw error;}
    await fs.writeFile(artifact,archive,{flag:'wx'});
    await fs.writeFile(artifact+'.sha256',hash+'  '+path.basename(artifact)+'\n',{flag:'wx'});
    console.log('Release package PASS: release/'+path.basename(artifact)+' (allowlisted files; no filled environment files, logs, evidence or node_modules)');
  }finally{
    const resolved=path.resolve(staging);
    if(!resolved.startsWith(outputRoot+path.sep)||!path.basename(resolved).startsWith('stage-'))throw new Error('Unsafe cleanup target');
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(()=>{console.error('Release packaging failed; no secrets printed. Check build, secret scan and tar availability.');process.exitCode=1;});
