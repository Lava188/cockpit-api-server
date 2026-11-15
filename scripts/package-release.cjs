const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {candidateFiles,checkFiles}=require('./secret-check.cjs');
const run=promisify(execFile),root=path.join(__dirname,'..');
async function walk(base,prefix=''){
  const result=[];for(const e of await fs.readdir(path.join(base,prefix),{withFileTypes:true})){
    const relative=path.posix.join(prefix,e.name);if(e.isSymbolicLink())throw new Error('Symlink in release inputs');
    if(e.isDirectory())result.push(...await walk(base,relative));else if(e.isFile())result.push(relative);
  }return result.sort();
}
async function main(){
  const inputs=await candidateFiles();await checkFiles(root,inputs);
  const source={};for(const file of inputs)source[file]=createHash('sha256').update(await fs.readFile(path.join(root,file))).digest('hex');
  const outputRoot=path.resolve(root,'release');await fs.mkdir(outputRoot,{recursive:true});
  const staging=path.join(outputRoot,'stage-'+randomUUID());await fs.mkdir(staging);
  try{
    for(const file of ['package.json','package-lock.json'])await fs.copyFile(path.join(root,file),path.join(staging,file));
    for(const dir of ['dist','migrations','deploy'])await fs.cp(path.join(root,dir),path.join(staging,dir),{recursive:true,dereference:false});
    await fs.mkdir(path.join(staging,'scripts'));await fs.copyFile(path.join(root,'scripts/check-runtime.cjs'),path.join(staging,'scripts/check-runtime.cjs'));
    // Explicit reviewed operator smoke command; no mock test payloads or evidence.
    await fs.mkdir(path.join(staging,'test'));await fs.copyFile(path.join(root,'test/neon-real-e2e.cjs'),path.join(staging,'test/neon-real-e2e.cjs'));
    const files=await walk(staging);await checkFiles(staging,files);
    const content={};for(const file of files)content[file]=createHash('sha256').update(await fs.readFile(path.join(staging,file))).digest('hex');
    const manifest={node:process.version,source,content,dependencyInstall:'npm ci --omit=dev --ignore-scripts',note:'Content hashes are reproducible; tar container metadata may vary by platform. Review and commit the source before deployment.'};
    const serialized=JSON.stringify(manifest,null,2)+'\n';
    const id=createHash('sha256').update(serialized).digest('hex').slice(0,16);
    await fs.writeFile(path.join(staging,'release-manifest.json'),serialized);
    const artifact=path.join(outputRoot,'gateway-'+id+'.tar.gz');
    await run('tar',['-czf',artifact,'-C',staging,'.'],{windowsHide:true});
    const hash=createHash('sha256').update(await fs.readFile(artifact)).digest('hex');
    await fs.writeFile(artifact+'.sha256',hash+'  '+path.basename(artifact)+'\n');
    console.log('Release package PASS: release/'+path.basename(artifact)+' (allowlisted files; no filled environment files, logs, evidence or node_modules)');
  }finally{
    const resolved=path.resolve(staging);
    if(!resolved.startsWith(outputRoot+path.sep)||!path.basename(resolved).startsWith('stage-'))throw new Error('Unsafe cleanup target');
    await fs.rm(resolved,{recursive:true,force:true});
  }
}
main().catch(()=>{console.error('Release packaging failed; no secrets printed. Check build, secret scan and tar availability.');process.exitCode=1;});
