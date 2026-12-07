const assert=require('node:assert/strict');
const {copyFile,mkdir,mkdtemp,readdir,rm}=require('node:fs/promises');
const {join}=require('node:path');
const {pathToFileURL}=require('node:url');

async function migrateThrough(t,pool,latest) {
  const dir=await mkdtemp(join('.test-data','migration-checkpoint-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const runner=join(dir,'dist','database','migrate.js');
  await mkdir(join(dir,'dist','database'),{recursive:true});
  await mkdir(join(dir,'migrations'));
  await copyFile('dist/database/migrate.js',runner);
  for(const name of (await readdir('migrations')).filter(name=>/^\d{3}_/.test(name) && Number(name.slice(0,3))<=latest))
    await copyFile(join('migrations',name),join(dir,'migrations',name));
  const {migrate}=await import(pathToFileURL(runner).href);
  return migrate(pool);
}

function assertCurrentMigrationHistory(current,historical) {
  assert.deepEqual(current.map(record=>Number(record.version.slice(0,3))),
    Array.from({length:45},(_,index)=>index+1));
  assert.deepEqual(current.slice(0,historical.length),historical);
}

module.exports={migrateThrough,assertCurrentMigrationHistory};
