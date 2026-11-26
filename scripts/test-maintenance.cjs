// Every baseline file remains intact. Mixed live-contract files run in the pinned historical snapshot.
const {readdirSync}=require('node:fs');
const {spawnSync}=require('node:child_process');

const keep=[
  'billing-migration','billing-readiness-upgrade','billing-review-upgrade','catalog-migration',
  'config','database','gateway-startup','release','sanitize','sse'
];
const legacy=[
  'admin','admin-final-patch','billing-business','billing-evidence-readiness','billing-review','billing',
  'catalog','final-patch','gateway','integration','mock-upstream','privileges','rate','sources','task13-final-patch'
];
const transition=['maintenance'];
const paths=names=>names.map(name=>'test/'+name+'.test.cjs');
const known=paths([...keep,...legacy,...transition]).sort();
const files=readdirSync('test').filter(name=>name.endsWith('.test.cjs')).map(name=>'test/'+name).sort();
if (files.join('\n')!==known.join('\n')) throw new Error('Classify each test file in scripts/test-maintenance.cjs');
const selected=process.argv.includes('--integration') ? transition : [...keep,...transition];
console.log('Active maintenance contract: '+selected.length+' files. '+legacy.length+' legacy or mixed files run in the Task 1.4 snapshot.');
const result=spawnSync(process.execPath,['--test','--test-concurrency=1',...paths(selected)],{stdio:'inherit',windowsHide:true});
if(result.error) throw result.error;
process.exitCode=result.status ?? 1;
