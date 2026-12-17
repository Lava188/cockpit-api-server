// Run the current contract and keep historical-only cases in their pinned snapshots.
const {readdirSync}=require('node:fs');
const {spawnSync}=require('node:child_process');

const keep=[
  'billing-readiness-upgrade','billing-review-upgrade','catalog-migration',
  'config','database','gateway-startup','release','sanitize','sse'
];
const legacy=[
  'admin','admin-final-patch','billing-business','billing-evidence-readiness','billing-review','billing',
  'catalog','final-patch','gateway','integration','mock-upstream','privileges','rate','sources','task13-final-patch'
];
// The original 007-to-008 test compares SELECT * before and after; 011 adds
// an Entitlement discriminator. Keep that assertion in the 1.5.1 snapshot.
const priorMaintenance=['billing-migration'];
const remote=['upstream-harness','upstream-direct','upstream-execution','upstream-gateway','upstream-cockpit','upstream-black-box'];
const transition=['legacy-fulfillment-deactivation','legacy-fulfillment-upgrade','maintenance','subscription-catalog','subscription-migration','subscription-authorization','gateway-transport','protocol-usage','transport-security','source-identity','source-identity-review-safety','commerce','shop-tns-e2e','agent-contract',...remote,'source-operations','upstream-local-real','native-agent-session','operational-gateway','source-allocation-read','operations-monitoring','telegram',
  // Task 3.6/3.7 (B07): every Telegram and procurement file is classified so the classifier cannot stop npm test early.
  'telegram-stars','telegram-fulfillment','telegram-commercial','procurement','procurement-process','procurement-rollout','procurement-r2','procurement-r3',
  'procurement-r4','procurement-r5','procurement-r5-execution','procurement-r6','procurement-r6-execution','procurement-r7','procurement-catalog','procurement-hardening','procurement-auto-import','procurement-auto-approve','sepay-autobuy',
  'sepay-webhook','sepay-telegram','sepay-commerce','sepay-http','sepay-plan-prices',
  // Task 3.10 connector profiles and native credit lots.
  'connector-profiles','credit-lots',
  // Task 3.10 profile engine, transport, profiled connector, fake Sky (W1/W4) and the worker wiring (W6).
  'profile-engine','profile-transport','profiled-connector','sky-world-fake','procurement-coin-wiring',
  // Task 3.10 follow-up: the operator workflow after the read test (fake Sky, disposable database).
  'procurement-operator-workflow'];
const paths=names=>names.map(name=>'test/'+name+'.test.cjs');
const known=paths([...keep,...legacy,...priorMaintenance,...transition]).sort();
const files=readdirSync('test').filter(name=>name.endsWith('.test.cjs')).map(name=>'test/'+name).sort();
if (files.join('\n')!==known.join('\n')) throw new Error('Classify each test file in scripts/test-maintenance.cjs');
const selected=process.argv.includes('--remote') ? remote :
  process.argv.includes('--integration') ? transition : [...keep,...transition];
console.log('Active subscription and maintenance contract: '+selected.length+' files. '+legacy.length+' legacy or mixed files run in the Task 1.4 snapshot.');
console.log(priorMaintenance.length+' earlier migration file runs in the Task 1.5.1 snapshot.');
const result=spawnSync(process.execPath,['--test','--test-concurrency=1',...paths(selected)],{stdio:'inherit',windowsHide:true});
if(result.error) throw result.error;
process.exitCode=result.status ?? 1;
