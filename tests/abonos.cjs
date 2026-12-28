const fs=require('node:fs'),assert=require('node:assert/strict');
const src=fs.readFileSync('firebase-runtime.js','utf8');
const part=(a,b)=>src.slice(src.indexOf(a),src.indexOf(b,src.indexOf(a)));
const {paymentSnapshot,mapTransactions,mapClient,changeLedger,correctionPatch}=Function(`
const EDGAR_UID='admin',RAMON_EMAIL='old',safeNum=Number;
${part('const atDate=', '\n};')}\n};
${part('function normalizeMovements','function mapActivity')}
${part('function paymentSnapshot','function correctPayment')}
return {paymentSnapshot,mapTransactions,mapClient,changeLedger,correctionPatch}`)();
const pay={monto:-20.25,fecha:'2026-12-22',cobrador:'Ana',metodoPago:'efectivo',folioRecibo:'NM-01'};
const charge={monto:100,fecha:'2026-12-01'};
const entries=(card,id='a')=>mapTransactions('admin',id,card,{});
const balance=c=>entries(c).reduce((n,x)=>n+x.rawMovement.monto,0);
for(const legacy of [true,false]){
 const a={folio:86,nombre:'Uno',movimientos:legacy?[charge,pay]:[charge],...(!legacy?{movimientosNuevos:{abc:pay}}:{})};
 const b={folio:86,nombre:'Dos',movimientos:[charge]};
 const p=paymentSnapshot(entries(a)[1],mapClient('admin','a',a,{}));
 const users={admin:{profile:{accessStatus:'active'},clientes:{a,b}},agent:{activity:{r:{action:'solicitud_abono',status:'Pendiente',payment:p,detail:'error',at:'today'}}}};
 const op={p,stamp:'fix_1',reason:'error',at:'now',request:{uid:'agent',id:'r',detail:'error',at:'today'},target:mapClient('admin','b',b,{})};
 function run(kind,extra={},actor='admin',base=users){return changeLedger(structuredClone(base),actor,{...op,kind,...extra})}
 assert.throws(()=>run('cancel',{},'agent'));
 assert.throws(()=>run('approve',{request:null}));
 assert.throws(()=>run('move',{target:mapClient('admin','a',a,{})}));
 assert.throws(()=>run('cancel',{reason:''}));
 const low=structuredClone(users);low.admin.clientes.b.movimientos=[{...charge,monto:10}];
 assert.throws(()=>run('move',{},'admin',low));
 for(const kind of ['cancel','approve','reject','move']){
  const patch=correctionPatch(structuredClone(users),'admin',{...op,kind});
  assert.deepEqual(Object.keys(patch).sort(),['admin/activity/fix_1','agent/activity/r',...(kind==='reject'?[]:['admin/clientes/a/correccionesAbono/'+p.source+'_'+p.key]),...(kind==='move'?['admin/clientes/b/movimientosNuevos/fix_1']:[])].sort());
  if(kind==='move')assert.equal(patch['admin/clientes/b/movimientosNuevos/fix_1'].concepto,'Abono');
  const updated=run(kind),cards=updated.admin.clientes;
  assert.equal(balance(cards.a),kind==='reject'?79.75:100);
  assert.equal(balance(cards.b),kind==='move'?79.75:100);
  assert.equal(updated.agent.activity.r.status,kind==='reject'?'Rechazada':kind==='move'?'Reasignada':'Autorizada');
  assert.deepEqual(updated.admin.activity.fix_1.original,pay);
  assert.throws(()=>run('approve',{stamp:'fix_2'},'admin',updated));
  if(kind==='move'){
    const moved=entries(cards.b,'b')[1];
    assert.equal(moved.folioRecibo,'NM-01');
    assert.equal(moved.rawMovement.cobrador,'Ana');
    assert.equal(moved.at,p.at);
  }
 }
}
console.log('OK legacy + new');