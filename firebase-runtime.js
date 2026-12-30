import { firebaseConfig } from './firebase-config.js';
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail, getIdTokenResult, setPersistence, browserLocalPersistence, inMemoryPersistence } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js';
import { getDatabase, ref, get, set, update, onValue, onDisconnect, runTransaction } from 'https://www.gstatic.com/firebasejs/13.4.0/firebase-database.js';

const PROJECT='novedades-meza-control-360';
const DB_URL='https://novedades-meza-control-360-default-rtdb.firebaseio.com';
const ROOT='sistema_cobranza';
const EDGAR_UID='iJGgbTijlJbBDdkJ6Z9CaMpcIUu2';
const EDGAR_EMAIL='edgarmeza@admin.com';
const RAMON_UID='8Bk0nmSvjndRI4bCzE52Ym0FGlD2';
const RAMON_EMAIL='ramonlopez@grupomeza.com';
const $=s=>document.querySelector(s);
const clone=x=>JSON.parse(JSON.stringify(x));
const esc=x=>String(x??'');
const isoDate=x=>{
  if(!x)return new Date().toISOString().slice(0,10);
  const s=String(x);return /^\d{4}-\d{2}-\d{2}$/.test(s)?s:new Date(s).toISOString().slice(0,10);
};
const atDate=x=>{
  if(!x)return new Date().toISOString();
  const s=String(x);return /^\d{4}-\d{2}-\d{2}$/.test(s)?`${s}T12:00:00.000Z`:new Date(s).toISOString();
};
const safeNum=x=>Number.isFinite(Number(x))?Number(x):0;
const hashColor=str=>{let h=0;for(const ch of String(str))h=(h*31+ch.charCodeAt(0))>>>0;const palette=['#b98758','#648f8a','#8c82b5','#8b9a69','#b66c5d'];return palette[h%palette.length];};
const configReady=!!(firebaseConfig?.apiKey&&!String(firebaseConfig.apiKey).startsWith('PEGA_')&&firebaseConfig.projectId===PROJECT&&firebaseConfig.authDomain==='novedades-meza-control-360.firebaseapp.com'&&firebaseConfig.databaseURL===DB_URL&&firebaseConfig.appId&&!String(firebaseConfig.appId).startsWith('PEGA_'));
let app=null,auth=null,db=null,currentUser=null,currentRole=null,ownerUid=EDGAR_UID;
let isAuthenticated=false,pinConfigured=false,locationSharing=false,locationWatch=null;
let authReady=false,loginInProgress=false,logoutInProgress=false,sessionEpoch=0;
let baseline=null,saveChain=Promise.resolve(),unsubs=[],activeClientUnsubs=new Map(),localWriteInProgress=0;
let realtimeTimer=null,realtimePending=false,realtimeInFlight=false,realtimeEpoch=0,queuedWrites=0,writeVersion=0,latestAdminSnapshot=null,latestBrand;
const REALTIME_BATCH_MS=250;
const rootRef=path=>ref(db,`${ROOT}/${path}`);
const setGate=(msg)=>{window.MezaApp?.setGateVisible(true);window.MezaApp?.setGateMessage(msg);};
const status=(label,ok=true)=>window.MezaApp?.setConnection(label,ok);
const toast=(msg,type='success')=>window.MezaApp?.notify(msg,type);

function normalizeMovements(raw){
  if(Array.isArray(raw))return raw;
  if(raw&&typeof raw==='object')return Object.keys(raw).sort((a,b)=>Number(a)-Number(b)).map(k=>raw[k]);
  return [];
}
function mapUser(uid,user,claims){
  const p=user?.profile||{},loc=user?.location||{};
  const active=p.accessStatus==='active'&&p.accountDeleted!==true;
  const role=claims?.[uid]|| (uid===EDGAR_UID?'admin':'collector');
  const updated=loc.updatedAt?new Date(loc.updatedAt).getTime():0;
  const age=updated?Math.max(0,Math.floor((Date.now()-updated)/60000)):999999;
  const sharing=loc.sharing===true;
  const gps=sharing&&age<=2?'live':sharing?'stale':'offline';
  const hasLocation=Number.isFinite(Number(loc.lat))&&Number.isFinite(Number(loc.lng));
  return {id:uid,name:p.nombre||p.nombreCobrador||p.email||uid,email:p.email||'',role:p.puesto||p.roleLabel||(role==='admin'?'Administrador':'Cobrador de ruta'),phone:p.telefono||p.telefonoCobrador||'—',access:active?'active':'paused',gps,lat:hasLocation?Number(loc.lat):null,lng:hasLocation?Number(loc.lng):null,hasLocation,zone:loc.zone||loc.address||(hasLocation?`${Number(loc.lat).toFixed(5)}, ${Number(loc.lng).toFixed(5)}`:'Sin ubicación registrada'),lastSeenMin:age,color:hashColor(uid),route:p.route||p.ruta||'Sin ruta asignada',shift:p.shift||p.horario||'Sin horario',uid,locationSharing:sharing};
}
function movementType(m){
  const amount=safeNum(m?.monto);
  if(amount>0)return 'charge';
  if(m?.tipoPago==='initial'||m?.tipoPago==='payment')return m.tipoPago;
  if(String(m?.concepto||'').toLowerCase().includes('enganche'))return 'initial';
  return 'payment';
}
function newMovementEntries(raw){
  if(Array.isArray(raw))return raw.map((m,index)=>({key:String(index),movement:m}));
  if(raw&&typeof raw==='object')return Object.entries(raw).map(([key,movement])=>({key,movement}));
  return [];
}
function allClientMovementEntries(c){
  const legacy=normalizeMovements(c.movimientos).map((movement,index)=>({movement,source:'legacy',key:String(index),index}));
  const added=newMovementEntries(c.movimientosNuevos).map(({key,movement})=>({movement,source:'new',key,index:null}));
  return [...legacy,...added].filter(e=>e.movement&&!c.correccionesAbono?.[e.source+'_'+e.key]);
}
function mapClient(ownerUid,clientId,c,usersByUid,movements=allClientMovementEntries(c)){
  const total=movements.reduce((sum,item)=>sum+Math.max(0,safeNum(item.movement?.monto)),0);
  const assigned=c.currentAssignedCollectorUid||c.assignedCollectorUid||ownerUid;
  return {
    id:clientId,ownerUid,folio:String(c.folio??''),creationId:c.control360CreationId||'',name:c.nombre||'',item:c.producto||'',total:Math.round(total*100)/100,
    down:safeNum(c.enganche),weekly:safeNum(c.abonoSemanal),collectorId:assigned,archived:c.archivada===true,deleted:c.deleted===true,
    address:c.direccion||'',phone:c.telefono||'',notes:c.notas||'',createdAt:c.createdAt||'',portfolioTag:c.adminPortfolioTag||'',portfolioTagLabel:c.adminPortfolioTagLabel||'',
    sourceTransferredTo:c.transferredTo||'',rawCosto:safeNum(c.costo),
    movementCount:movements.length
  };
}
function mapTransactions(ownerUid,clientId,c,collectorByEmail,movements=allClientMovementEntries(c)){
  return movements.map(({movement:m,source,key,index})=>{
    const rawAmount=safeNum(m?.monto),type=movementType(m),legacyCollector=String(m?.cobrador||''),email=m?.cobradorEmail||(legacyCollector.includes('@')?legacyCollector:'');
    const collectorId=email? (email.toLowerCase()===RAMON_EMAIL.toLowerCase()?EDGAR_UID:(collectorByEmail[email.toLowerCase()]||'')) : '';
    const id=m?.control360Id||(source==='legacy'?`legacy_${clientId}_${index}`:`new_${clientId}_${key}`);
    return {id,clientId,ownerUid,collectorId,type,amount:Math.abs(rawAmount),method:m?.metodoPago||m?.metodo||'efectivo',at:m?.hora&&m.fecha?`${m.fecha}T${m.hora}`:atDate(m?.fecha||m?.createdAt),note:m?.concepto||'',folioRecibo:m?.folioRecibo||'',legacyIndex:index,ledgerSource:source,eventKey:source==='new'?key:null,rawMovement:m};
  });
}
function mapActivity(users){
  const out=[];
  for(const [uid,u] of Object.entries(users||{})){
    if(uid===RAMON_UID)continue;
    const activity=u?.activity||{};
    for(const [id,a] of Object.entries(activity))out.push({id,uid,payment:a.payment,status:a.status,resolvedAt:a.resolvedAt,resolution:a.resolution,collectorId:a.collectorId||uid,clientId:a.clientId||null,action:a.action||'nota',at:a.at||new Date().toISOString(),detail:a.detail||'',amount:null,actorUid:a.actorUid||uid});
  }
  return out.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
}
function mapTasks(users){
  const out=[];
  for(const [uid,u] of Object.entries(users||{})){if(uid===RAMON_UID)continue;for(const [id,t] of Object.entries(u?.tasks||{}))out.push({id,collectorId:t.collectorId||uid,clientId:t.clientId||'',title:t.title||'Actividad',due:t.due||new Date().toISOString().slice(0,10),time:t.time||'09:00',priority:t.priority||'media',status:t.status||'pending',type:t.type||'seguimiento',note:t.note||'',sourceCollectorLabel:t.sourceCollectorLabel||'',createdAt:t.createdAt||new Date().toISOString(),completedAt:t.completedAt||''});}
  return out;
}
function buildData(users,role,uid){
  // Admin sees active and suspended employee profiles so suspended users can be reactivated.
  // Suspended users remain unable to authenticate because the profile status is checked on every session.
  const visibleUsers=Object.entries(users||{}).filter(([id,u])=>id!==RAMON_UID&&!!u?.profile&&u?.profile?.accountDeleted!==true);
  const claims={};visibleUsers.forEach(([id])=>claims[id]=id===EDGAR_UID?'admin':'collector');
  const collectors=visibleUsers.map(([id,u])=>mapUser(id,u,claims));
  const collectorByEmail={};collectors.forEach(c=>collectorByEmail[c.email.toLowerCase()]=c.id);
  const clients=[],tx=[];
  if(role==='admin'){
    for(const [owner,u] of Object.entries(users||{})){
      for(const [cid,c] of Object.entries(u?.clientes||{})){
        const movements=allClientMovementEntries(c);
        clients.push(mapClient(owner,cid,c,users,movements));
        tx.push(...mapTransactions(owner,cid,c,collectorByEmail,movements));
      }
    }
  }
  const tasks=mapTasks(users);
  const audit=mapActivity(users);
  return {collectors,clients,tx:tx.sort((a,b)=>b.at.localeCompare(a.at)),audit,tasks,meta:{created:Date.now(),version:4,brand:{name:'Novedades Meza',tag:'CONTROL 360',tagline:'Panel administrativo y supervisión de cobranza',logo:'',adminName:'Edgar Meza',adminRole:'Administrador'},security:{pinConfigured:false}}};
}
async function loadAdminData(){
  const [snap,brandSnap]=await Promise.all([get(rootRef('users')),get(rootRef('publicConfig/brand'))]);
  return adminDataFromSnapshot(snap,brandSnap.val(),currentUser.uid);
}
function adminDataFromSnapshot(snap,brandValue,uid){
  const users=snap.val()||{};
  const result=buildData(users,'admin',uid);
  if(brandValue)result.meta.brand={...result.meta.brand,...brandValue};
  const settings=users[EDGAR_UID]?.settings||{};
  result.meta.security.pinConfigured=!!(settings.securityPinSalt&&settings.securityPinHash);
  return result;
}
// Use a bounded worker pool rather than waiting for the slowest request in every batch.
// Results keep the assignment index order; incomplete reads still fail the whole load.
async function readAssignedClients(index){
  const entries=Object.entries(index||{}),results=new Array(entries.length);
  let next=0;
  await Promise.all(Array.from({length:Math.min(20,entries.length)},async()=>{
    while(next<entries.length){
      const position=next++;
      const [cid,ownerValue]=entries[position];
      const owner=typeof ownerValue==='string'?ownerValue:(ownerValue?.ownerUid||EDGAR_UID);
      const snap=await get(rootRef(`users/${owner}/clientes/${cid}`));
      results[position]=snap.exists()?{owner,cid,val:snap.val()}:null;
    }
  }));
  return results.filter(Boolean);
}
async function loadCollectorData(uid,verifiedProfile=null){
  // Independent reads run together. Only the assignment index gates client reads.
  const assignedPromise=get(rootRef(`users/${uid}/assignedClients`)).then(snap=>readAssignedClients(snap.val()||{}));
  const [profile,locationSnap,items,taskSnap,activitySnap,brandSnap]=await Promise.all([
    verifiedProfile?Promise.resolve(verifiedProfile):get(rootRef(`users/${uid}/profile`)).then(snap=>snap.val()||{}),
    get(rootRef(`users/${uid}/location`)),assignedPromise,
    get(rootRef(`users/${uid}/tasks`)),get(rootRef(`users/${uid}/activity`)),get(rootRef('publicConfig/brand'))
  ]);
  const collector=mapUser(uid,{profile,location:locationSnap.val()||{}},{[uid]:'collector'});
  const clients=[],tx=[];
  const collectorByEmail={[collector.email.toLowerCase()]:uid,[RAMON_EMAIL]:EDGAR_UID,[EDGAR_EMAIL]:EDGAR_UID};
  for(const item of items){
    const movements=allClientMovementEntries(item.val);
    clients.push(mapClient(item.owner,item.cid,item.val,{},movements));
    tx.push(...mapTransactions(item.owner,item.cid,item.val,collectorByEmail,movements));
  }
  const result={collectors:[collector],clients,tx:tx.sort((a,b)=>b.at.localeCompare(a.at)),audit:Object.entries(activitySnap.val()||{}).map(([id,a])=>({id,uid,payment:a.payment,status:a.status,resolvedAt:a.resolvedAt,resolution:a.resolution,collectorId:uid,clientId:a.clientId||null,action:a.action||'nota',at:a.at||new Date().toISOString(),detail:a.detail||'',amount:null})),tasks:Object.entries(taskSnap.val()||{}).map(([id,t])=>({id,collectorId:uid,...t})),meta:{created:Date.now(),version:4,brand:{name:'Novedades Meza',tag:'CONTROL 360',tagline:'Panel administrativo y supervisión de cobranza',logo:'',adminName:'Edgar Meza',adminRole:'Administrador',...(brandSnap.val()||{})},security:{pinConfigured:false}}};
  return result;
}
// A signed-in user must pass role and active-profile checks before the application unlocks.
function assertLoginAttempt(user,attempt){
  if(attempt!==sessionEpoch||!loginInProgress||logoutInProgress||auth?.currentUser?.uid!==user.uid)
    throw new Error('La sesión cambió durante la validación. Vuelve a iniciar sesión.');
}
async function activateUser(user,attempt){
  assertLoginAttempt(user,attempt);
  if(user.uid===RAMON_UID)throw new Error('Esta cuenta fue deshabilitada. Toda la cartera y operación quedó consolidada bajo Edgar.');
  const uid=user.uid;
  // Read only the signed-in user's profile while the mandatory token refresh runs.
  // If it was denied during a token refresh, retry after claims are validated.
  const profileRead=get(rootRef(`users/${uid}/profile`)).then(snap=>({snap}),error=>({error}));
  const token=await getIdTokenResult(user,true);
  assertLoginAttempt(user,attempt);
  const role=token.claims?.role;
  if(!['admin','collector'].includes(role))throw new Error('Tu cuenta todavía no tiene un rol autorizado. El administrador debe ejecutar el configurador de cuentas.');
  const profileResult=await profileRead;
  const profileSnap=profileResult.snap||await get(rootRef(`users/${uid}/profile`));
  assertLoginAttempt(user,attempt);
  const profile=profileSnap.val()||{};
  if(profile.accessStatus!=='active'||profile.accountDeleted===true)throw new Error('Tu acceso está suspendido o no está habilitado. Contacta al administrador.');
  if(role==='admin'&&uid!==EDGAR_UID)throw new Error('El rol administrador no corresponde al UID principal configurado.');
  if(role==='collector'&&uid===EDGAR_UID)throw new Error('El UID principal debe usar el rol administrador.');
  currentUser=user;currentRole=role;
  showGate('Cargando cartera y movimientos…');
  const remote=role==='admin'?await loadAdminData():await loadCollectorData(uid,profile);
  assertLoginAttempt(user,attempt);
  ownerUid=role==='admin'?EDGAR_UID:uid;
  locationSharing=!!remote.collectors.find(c=>c.id===uid)?.locationSharing;
  pinConfigured=role==='admin'&&!!remote.meta?.security?.pinConfigured;
  baseline=clone(remote);isAuthenticated=true;
  window.MezaApp?.applyRemoteData(remote,role,uid);
  window.MezaApp?.setGateVisible(false);
  status('FIREBASE EN LÍNEA',true);
  const logo=$('#brandLogo')?.src||'';if($('#firebaseLoginLogo')&&logo)$('#firebaseLoginLogo').src=logo;
  subscribeRealtime();
  if(role==='collector')window.MezaApp?.notify('Sesión de cobrador iniciada. Solo puedes consultar tu cartera y registrar cobros.','success');
  else window.MezaApp?.notify('Sesión de administrador iniciada. Cartera histórica sincronizada.','success');
}
// Batch bursts of initial client callbacks instead of reloading the portfolio per callback.
function stopRealtime(){
  realtimeEpoch++;
  if(realtimeTimer!==null)clearTimeout(realtimeTimer);
  realtimeTimer=null;realtimePending=false;realtimeInFlight=false;
  latestAdminSnapshot=null;latestBrand=undefined;
  unsubs.forEach(fn=>{try{fn();}catch{}});unsubs=[];
  activeClientUnsubs.forEach(fn=>{try{fn();}catch{}});activeClientUnsubs.clear();
}
function sameRemoteData(a,b){
  if(!a||!b)return false;
  for(const k of ['collectors','clients','tx','audit','tasks']){
    if(a[k]?.length!==b[k]?.length||JSON.stringify(a[k])!==JSON.stringify(b[k]))return false;
  }
  return JSON.stringify(a.meta?.brand)===JSON.stringify(b.meta?.brand)&&JSON.stringify(a.meta?.security)===JSON.stringify(b.meta?.security);
}
function scheduleRealtimeRefresh(){
  if(!isAuthenticated||!currentUser||logoutInProgress)return;
  realtimePending=true;
  if(realtimeTimer!==null||realtimeInFlight||localWriteInProgress||queuedWrites)return;
  const epoch=realtimeEpoch;
  realtimeTimer=setTimeout(()=>{if(epoch!==realtimeEpoch)return;realtimeTimer=null;void flushRealtimeRefresh(epoch);},REALTIME_BATCH_MS);
}
async function flushRealtimeRefresh(epoch=realtimeEpoch){
  if(epoch!==realtimeEpoch||!realtimePending||!isAuthenticated||!currentUser||logoutInProgress||realtimeInFlight||localWriteInProgress||queuedWrites)return;
  realtimePending=false;realtimeInFlight=true;
  const uid=currentUser.uid,role=currentRole,version=writeVersion;
  try{
    const fresh=role==='admin'&&latestAdminSnapshot
      ?adminDataFromSnapshot(latestAdminSnapshot,latestBrand===undefined?baseline?.meta?.brand:latestBrand,uid)
      :role==='admin'?await loadAdminData():await loadCollectorData(uid);
    if(epoch!==realtimeEpoch||!isAuthenticated||logoutInProgress||currentUser?.uid!==uid||currentRole!==role)return;
    if(queuedWrites||localWriteInProgress||version!==writeVersion){realtimePending=true;return;}
    pinConfigured=!!fresh.meta?.security?.pinConfigured;
    if(!sameRemoteData(baseline,fresh)){
      baseline=clone(fresh);
      window.MezaApp?.applyRemoteData(fresh,role,uid);
    }
  }catch(e){
    if(epoch===realtimeEpoch&&isAuthenticated)toast('No se pudo actualizar la cartera: '+e.message,'error');
  }finally{
    if(epoch===realtimeEpoch){realtimeInFlight=false;if(realtimePending)scheduleRealtimeRefresh();}
  }
}
function subscribeRealtime(){
  stopRealtime();
  const uid=currentUser?.uid,epoch=realtimeEpoch;
  const valid=()=>epoch===realtimeEpoch&&isAuthenticated&&currentUser?.uid===uid;
  const onError=err=>{if(valid())toast('Error de sincronización en tiempo real: '+err.message,'error');};
  const listen=(path,callback)=>unsubs.push(onValue(rootRef(path),snap=>{if(valid())callback(snap);},onError));
  if(currentRole==='admin'){
    listen('users',snap=>{latestAdminSnapshot=snap;scheduleRealtimeRefresh();});
    listen('publicConfig/brand',snap=>{latestBrand=snap.val();scheduleRealtimeRefresh();});
  }else{
    listen('users/'+uid+'/activity',()=>scheduleRealtimeRefresh());
    listen('users/'+uid+'/assignedClients',snap=>{
      attachCollectorClientListeners(uid,snap.val()||{},epoch);
      scheduleRealtimeRefresh();
    });
  }
}
function attachCollectorClientListeners(uid,index,epoch=realtimeEpoch){
  const desired=new Set();
  for(const [cid,ownerValue] of Object.entries(index||{})){
    const owner=typeof ownerValue==='string'?ownerValue:(ownerValue?.ownerUid||EDGAR_UID);
    const path='users/'+owner+'/clientes/'+cid;
    desired.add(path);
    if(activeClientUnsubs.has(path))continue;
    const unsub=onValue(rootRef(path),()=>{
      if(epoch===realtimeEpoch&&isAuthenticated&&currentUser?.uid===uid)scheduleRealtimeRefresh();
    },err=>{
      if(epoch===realtimeEpoch&&isAuthenticated&&currentUser?.uid===uid)toast('No se pudo actualizar un cliente: '+err.message,'error');
    });
    activeClientUnsubs.set(path,unsub);
  }
  for(const [path,unsub] of activeClientUnsubs){
    if(!desired.has(path)){try{unsub();}catch{}activeClientUnsubs.delete(path);}
  }
}
function movementFromTx(tx,client){
  const user=(window.MezaApp?.getData()?.collectors||[]).find(c=>c.id===tx.collectorId)||{};
  const amount=safeNum(tx.amount)*(tx.type==='charge'?1:-1);
  const date=tx.at?.slice(0,10)||isoDate();
  const concept=tx.note||(tx.type==='charge'?'Cargo de cartera':tx.type==='initial'?'Enganche inicial':'Abono semanal');
  const suffix=String(tx.id||Date.now()).replace(/[^a-zA-Z0-9]/g,'').slice(-7).toUpperCase();
  return {concepto:concept,fecha:date,monto:amount,metodoPago:tx.method||'efectivo',cobrador:user.name||currentUser.displayName||currentUser.email,cobradorNombre:user.name||currentUser.displayName||currentUser.email,cobradorEmail:user.email||currentUser.email,cobradorTelefono:user.phone||'',createdAt:new Date().toISOString(),folioRecibo:tx.type==='charge'?'':(tx.folioRecibo||`NM-${date.replace(/-/g,'')}-${String(client.folio||client.id).replace(/[^a-zA-Z0-9]/g,'').slice(-5)}-${suffix}`),control360Id:tx.id,...(tx.type==='charge'?{}:{tipoPago:tx.type}),...(Number.isFinite(tx.previousBalance)?{saldoAnterior:tx.previousBalance,saldoRestante:tx.remainingBalance,hora:tx.at.slice(11,19)}:{})};
}
function sameMovement(existing,expected){
  return existing?.control360Id===expected.control360Id&&existing.monto===expected.monto&&existing.concepto===expected.concepto
    &&movementType(existing)===movementType(expected)&&existing.fecha===expected.fecha&&existing.metodoPago===expected.metodoPago&&existing.cobradorEmail===expected.cobradorEmail;
}
async function appendMovement(client,tx){
  const owner=client.ownerUid||EDGAR_UID;
  const m=movementFromTx(tx,client);
  // Stable, Firebase-safe key plus an atomic create-only transaction prevents two devices
  // from overwriting the same numeric array index or duplicating a payment on retry.
  const eventKey=String(tx.id||'').replace(/[.#$\/\[\]]/g,'_').replace(/[^A-Za-z0-9_-]/g,'_').slice(0,120);
  if(!eventKey)throw new Error('El movimiento no tiene un identificador válido.');
  const dest=rootRef(`users/${owner}/clientes/${client.id}/movimientosNuevos/${eventKey}`);
  const result=await runTransaction(dest,current=>current===null?m:undefined,{applyLocally:false});
  if(result.committed)return m;
  const existing=result.snapshot.val();
  if(sameMovement(existing,m))return existing;
  throw new Error('Conflicto: ya existe un movimiento con esa clave. El movimiento anterior se conservó.');
}
function newClientNode(c,transactions){
  const movements=transactions.map(t=>movementFromTx(t,c));
  return {nombre:c.name,producto:c.item,costo:safeNum(c.total),enganche:safeNum(c.down),abonoSemanal:safeNum(c.weekly),direccion:c.address||'',telefono:c.phone||'',notas:c.notes||'',folio:c.folio||'',createdAt:c.createdAt||new Date().toISOString(),movimientos:movements,archivada:!!c.archived,deleted:!!c.deleted,currentAssignedCollectorUid:c.collectorId||EDGAR_UID,currentAssignedCollectorEmail:(window.MezaApp?.getData()?.collectors||[]).find(x=>x.id===(c.collectorId||EDGAR_UID))?.email||EDGAR_EMAIL,adminPortfolioOwnerUid:EDGAR_UID,...(c.portfolioTag==='RAMON'?{adminPortfolioTag:'RAMON',adminPortfolioTagLabel:'Cartera de Ramón'}:{})};
}
async function updateAssignment(client,beforeCollector,newCollector){
  const owner=client.ownerUid||EDGAR_UID;const dest=client.id;
  const oldRef=rootRef(`users/${beforeCollector}/assignedClients/${dest}`);
  const newRef=rootRef(`users/${newCollector}/assignedClients/${dest}`);
  await set(rootRef(`users/${owner}/clientes/${dest}/currentAssignedCollectorUid`),newCollector);
  const collector=(window.MezaApp?.getData()?.collectors||[]).find(c=>c.id===newCollector);
  await set(rootRef(`users/${owner}/clientes/${dest}/currentAssignedCollectorEmail`),collector?.email||'');
  if(beforeCollector!==newCollector){await set(oldRef,null);await set(newRef,owner);}
}
async function persistDiff(current){
  if(!isAuthenticated||!currentUser)throw new Error('No hay sesión autenticada.');
  localWriteInProgress++;
  try{
  const before=baseline||{clients:[],tx:[],audit:[],tasks:[],collectors:[]};
  const prevClients=new Map((before.clients||[]).map(c=>[c.id,c]));
  const prevTx=new Set((before.tx||[]).map(t=>t.id));
  const prevAudit=new Set((before.audit||[]).map(a=>a.id));
  const prevTasks=new Map((before.tasks||[]).map(t=>[t.id,t]));
  const currentClients=new Map((current.clients||[]).map(c=>[c.id,c]));
  const newClientIds=new Set();
  for(const c of current.clients||[]){
    const old=prevClients.get(c.id);
    if(!old){
      if(currentRole!=='admin')throw new Error('Solo el administrador puede crear clientes.');
      const txs=(current.tx||[]).filter(t=>t.clientId===c.id);
      const node=newClientNode(c,txs);node.control360ClientId=c.id;
      const clientRef=rootRef(`users/${EDGAR_UID}/clientes/${c.id}`);
      const existing=await get(clientRef);
      if(existing.exists()&&existing.val()?.control360ClientId!==c.id)throw new Error(`Conflicto: el clientId ${c.id} ya existe en Firebase.`);
      if(!existing.exists())await set(clientRef,node);
      await set(rootRef(`users/${c.collectorId||EDGAR_UID}/assignedClients/${c.id}`),EDGAR_UID);
      newClientIds.add(c.id);
      continue;
    }
    if(currentRole!=='admin'&&old.collectorId!==currentUser.uid)throw new Error('No puedes modificar clientes que no pertenecen a tu cartera.');
    const owner=c.ownerUid||old.ownerUid||EDGAR_UID;const basePath=`users/${owner}/clientes/${c.id}`;
    const patch={};
    for(const [field,key] of [['name','nombre'],['item','producto'],['phone','telefono'],['address','direccion'],['notes','notas'],['weekly','abonoSemanal']])if(c[field]!==old[field])patch[key]=c[field]??'';
    if(c.total!==old.total){
      if(currentRole!=='admin')throw new Error('Solo el administrador puede modificar el costo total.');
      const diff=Number(c.total)-Number(old.total);
      if(diff<-.001)throw new Error('No se permite reducir el costo editando la ficha; registra un ajuste financiero autorizado para conservar el libro histórico.');
      if(diff>.001){
        await appendMovement({...c,ownerUid:owner},{id:`charge_adjust_${Date.now()}_${c.id}`,type:'charge',amount:diff,note:'Ajuste de cargo autorizado'});
        patch.costo=Number(c.total);
      }
    }
    if(c.archived!==old.archived)patch.archivada=!!c.archived;
    if(c.deleted!==old.deleted){patch.deleted=!!c.deleted;patch.archivada=!!c.deleted||!!c.archived;patch.deletedAt=c.deleted?new Date().toISOString():null;patch.deletedBy=c.deleted?currentUser.email:null;}
    if(c.collectorId!==old.collectorId){
      if(currentRole!=='admin')throw new Error('Solo el administrador puede reasignar clientes.');
      const to=(window.MezaApp?.getData()?.collectors||[]).find(x=>x.id===c.collectorId);
      patch.currentAssignedCollectorUid=c.collectorId;patch.currentAssignedCollectorEmail=to?.email||'';
      await updateAssignment({...c,ownerUid:owner},old.collectorId,c.collectorId);
    }
    if(Object.keys(patch).length)await update(rootRef(basePath),patch);
  }
  for(const tx of current.tx||[]){
    if(prevTx.has(tx.id)||newClientIds.has(tx.clientId))continue;
    const c=currentClients.get(tx.clientId);if(!c)continue;
    if(currentRole!=='admin'&&c.collectorId!==currentUser.uid)throw new Error('No puedes registrar movimientos en una cuenta ajena.');
    await appendMovement(c,tx);
  }
  for(const a of current.audit||[]){
    if(prevAudit.has(a.id))continue;
    const actor=currentUser.uid;
    await set(rootRef(`users/${actor}/activity/${a.id}`),{...a,actorUid:actor,createdAt:new Date().toISOString()});
  }
  for(const t of current.tasks||[]){
    const old=prevTasks.get(t.id);if(old&&JSON.stringify(old)===JSON.stringify(t))continue;
    const owner=t.collectorId||currentUser.uid;
    if(currentRole!=='admin'&&owner!==currentUser.uid)throw new Error('No puedes modificar tareas de otro cobrador.');
    const nextTask={...t};
    if(old&&old.collectorId&&old.collectorId!==owner){
      if(currentRole!=='admin')throw new Error('Solo el administrador puede reasignar tareas entre cobradores.');
      nextTask.reassignedFromUid=old.collectorId;nextTask.reassignedAt=new Date().toISOString();
      await set(rootRef(`users/${owner}/tasks/${t.id}`),nextTask);
      await set(rootRef(`users/${old.collectorId}/tasks/${t.id}`),null);
    }else{
      await set(rootRef(`users/${owner}/tasks/${t.id}`),nextTask);
    }
  }
  const prevCollectors=new Map((before.collectors||[]).map(c=>[c.id,c]));
  for(const c of current.collectors||[]){
    const old=prevCollectors.get(c.id);if(!old)continue;
    if(JSON.stringify([c.name,c.role,c.phone,c.route,c.shift,c.access])===JSON.stringify([old.name,old.role,old.phone,old.route,old.shift,old.access]))continue;
    if(currentRole!=='admin')throw new Error('Solo el administrador puede modificar perfiles de cobradores.');
    const patch={};if(c.name!==old.name)patch.nombre=c.name;if(c.role!==old.role)patch.puesto=c.role;if(c.phone!==old.phone)patch.telefono=c.phone;if(c.route!==old.route)patch.route=c.route;if(c.shift!==old.shift)patch.shift=c.shift;if(c.access!==old.access)patch.accessStatus=c.access==='active'?'active':'suspended';
    if(Object.keys(patch).length)await update(rootRef(`users/${c.id}/profile`),patch);
  }
  if(currentRole==='admin'&&JSON.stringify(current.meta?.brand||{})!==JSON.stringify(before.meta?.brand||{})){const brandValue=clone(current.meta.brand||{});delete brandValue.logo;await set(rootRef('publicConfig/brand'),brandValue);}
  const fresh=currentRole==='admin'?await loadAdminData():await loadCollectorData(currentUser.uid);
  pinConfigured=!!fresh.meta?.security?.pinConfigured;baseline=clone(fresh);if(!logoutInProgress&&isAuthenticated&&currentUser)window.MezaApp?.applyRemoteData(fresh,currentRole,currentUser.uid);
  }finally{localWriteInProgress=Math.max(0,localWriteInProgress-1);}
}
function queueSync(current){
  const snapshot=clone(current);
  return queueWrite(()=>persistDiff(snapshot));
}
async function queueWrite(write){
  if(!isAuthenticated||logoutInProgress||!currentUser)throw new Error('Inicia sesión para guardar cambios.');
  const epoch=sessionEpoch;
  queuedWrites++;writeVersion++;
  saveChain=saveChain.catch(()=>{}).then(()=>{
    if(epoch!==sessionEpoch||!isAuthenticated||!currentUser)throw new Error('La sesión terminó antes de guardar.');
    return write();
  }).finally(()=>{
    queuedWrites=Math.max(0,queuedWrites-1);
    if(realtimePending)scheduleRealtimeRefresh();
  });
  return saveChain;
}


// Financial changes only run as Edgar in a single multi-path update.
// Requests in activity are informational. Never execute instructions from them.
function paymentSnapshot(t,c){
  return {id:t.id,clientId:c.id,owner:c.ownerUid,folio:c.folio,name:c.name,item:c.item,
    amount:t.amount,at:t.at,receipt:t.folioRecibo,source:t.ledgerSource,key:t.eventKey??t.legacyIndex,
    by:String(t.rawMovement.cobradorNombre||t.rawMovement.cobrador||t.rawMovement.cobradorEmail||'Sin dato'),
    email:t.rawMovement.cobradorEmail||'',method:t.method};
}
function identicalPayment(a,b){
  return !!a&&!!b&&Object.keys(a).every(k=>a[k]===b[k]);
}
function checkPayment(card,p){
  if(!card||card.deleted||card.archivada)throw Error('Revisa que la tarjeta esté activa.');
  const t=mapTransactions(p.owner,p.clientId,card,{}).filter(x=>x.id===p.id);
  if(t.length!==1||t[0].type!=='payment'||!(t[0].rawMovement.monto<0)||
    !identicalPayment(paymentSnapshot(t[0],mapClient(p.owner,p.clientId,card,{})),p))
    throw Error('El abono cambió o ya fue corregido. Actualiza el historial.');
  return t[0].rawMovement;
}
function changeLedger(users,actor,op){
  if(actor!==EDGAR_UID||users[actor]?.profile?.accessStatus!=='active'||users[actor].profile.accountDeleted)throw Error('Se requiere a Edgar.');
  const {p,target,kind,reason,request,stamp,at}=op;
  const admin=users[actor],log=admin.activity??={};
  if(log[stamp]||!['cancel','move','approve','reject'].includes(kind)||!reason.trim()||reason.length>240)throw Error('Revisa la operación y el motivo.');
  const card=users[p.owner]?.clientes?.[p.clientId];
  const original=checkPayment(card,p);
  const pending=[];
  for(const [uid,u] of Object.entries(users)){
    for(const [id,a] of Object.entries(u.activity||{})){
      if(a?.action==='solicitud_abono'&&a.status==='Pendiente'&&identicalPayment(p,a.payment))pending.push({uid,id,a});
    }
  }
  const review=['approve','reject'].includes(kind);
  const selected=pending.find(x=>x.uid===request?.uid&&x.id===request?.id&&x.a.detail===request?.detail&&x.a.at===request?.at);
  if(review&&!selected)throw Error('La solicitud ya cambió. Abre de nuevo la bandeja.');
  const label={move:'Cambio de folio',cancel:'Cancelación',approve:'Cancelación autorizada',reject:'Solicitud rechazada'}[kind];
  let detail=label+' · '+p.folio+' · '+p.name+' · $'+p.amount+' · '+p.by+' · '+p.at+' · '+reason;
  if(kind==='move'){
    const dest=users[target.ownerUid]?.clientes?.[target.id];
    if(!dest||dest===card||dest.deleted||dest.archivada||String(dest.folio??'')!==target.folio||dest.nombre!==target.name||(dest.producto||'')!==target.item)
      throw Error('Verifica la tarjeta de destino.');
    const cents=allClientMovementEntries(dest).reduce((n,e)=>n+Math.round(Number(e.movement.monto)*100),0);
    const amount=Math.round(p.amount*100);
    if(!Number.isSafeInteger(cents)||!Number.isSafeInteger(amount)||amount<=0||amount>cents)throw Error('El saldo de destino es insuficiente.');
    const bucket=dest.movimientosNuevos??={};
    if(bucket[stamp]||Array.isArray(bucket))throw Error('No se puede confirmar el destino.');
    bucket[stamp]={...original,monto:-amount/100,concepto:String(original.concepto||"Abono"),fecha:String(original.fecha||p.at.slice(0,10)),tipoPago:"payment",control360Id:stamp,saldoAnterior:cents/100,saldoRestante:(cents-amount)/100};
    detail+=' → '+target.folio+' · '+target.name+' · '+target.item;
  }
  if(kind!=='reject'){
    const marks=card.correccionesAbono??={};
    marks[p.source+'_'+p.key]=stamp;
  }
  for(const x of pending){
    if(kind==='reject'&&x!==selected)continue;
    x.a.status=kind==='reject'?'Rechazada':kind==='move'?'Reasignada':'Autorizada';
    Object.assign(x.a,{resolvedAt:at,resolver:actor,resolution:reason});
  }
  log[stamp]={action:'correccion_abono',clientId:p.clientId,collectorId:actor,actorUid:actor,at,detail,
    payment:p,kind,reason,original,requests:pending.filter(x=>x.a.resolver===actor).map(x=>({uid:x.uid,id:x.id,reason:x.a.detail,at:x.a.at})),
    ...(kind==='move'?{destination:{id:target.id,owner:target.ownerUid,folio:target.folio}}:{})};
  return users;
}
// Only send leaves authorized by the production rules. Never replace users or a card.
function correctionPatch(users,uid,op){
  const {p,stamp,kind,target}=op;
  changeLedger(users,uid,op);
  const audit=users[uid].activity[stamp];
  const patch={[uid+'/activity/'+stamp]:audit};
  for(const r of audit.requests){
    patch[r.uid+'/activity/'+r.id]=users[r.uid].activity[r.id];
  }
  if(kind!=='reject'){
    patch[p.owner+'/clientes/'+p.clientId+'/correccionesAbono/'+p.source+'_'+p.key]=stamp;
  }
  if(kind==='move'){
    patch[target.ownerUid+'/clientes/'+target.id+'/movimientosNuevos/'+stamp]=
      users[target.ownerUid].clientes[target.id].movimientosNuevos[stamp];
  }
  return patch;
}
async function applyCorrection(uid,op){
  // Serialize Edgar's devices. A disconnect can release only its own reservation.
  const path=uid+'/settings/correctionLocks',lock=rootRef('users/'+path);
  const mine=path+'/'+op.stamp,ownRef=rootRef('users/'+mine);
  const release=onDisconnect(ownRef);
  await release.remove();
  let acquired=false;
  try{
    const claim=await runTransaction(lock,old=>old===null?{[op.stamp]:true}:undefined,{applyLocally:false});
    if(!claim.committed)throw Error('Hay una corrección en curso. Intenta de nuevo al terminar.');
    acquired=true;
    const users=(await get(rootRef('users'))).val();
    if(!users?.[uid]?.settings?.correctionLocks?.[op.stamp]||currentUser?.uid!==uid||currentRole!=='admin')
      throw Error('Se perdió la sesión de corrección.');
    const patch=correctionPatch(users,uid,op);
    patch[mine]=null;
    await update(rootRef('users'),patch);
    acquired=false;
  }finally{
    if(acquired)await set(ownRef,null);
    release.cancel().catch(()=>{});
  }
}
function correctPayment(op){
  return queueWrite(async()=>{
    const uid=currentUser.uid,p=op.p,at=new Date().toISOString(),stamp='fix_'+crypto.randomUUID();
    if(!op.reason.trim()||op.reason.length>240)throw Error('Indica el motivo.');
    if(op.kind==='request'){
      const card=(await get(rootRef('users/'+p.owner+'/clientes/'+p.clientId))).val();
      checkPayment(card,p);
      if(currentRole!=='collector'||(card.currentAssignedCollectorUid||card.assignedCollectorUid||p.owner)!==uid)throw Error('Revisa la cartera asignada.');
      const activity=rootRef('users/'+uid+'/activity');
      const previous=Object.values((await get(activity)).val()||{}).filter(a=>a?.action==='solicitud_abono'&&identicalPayment(p,a.payment));
      if(previous.some(a=>a.status==='Pendiente'))throw Error('Ya existe una solicitud pendiente.');
      const key='req_'+encodeURIComponent(JSON.stringify([p.owner,p.clientId,p.source,p.key,previous.length])).replaceAll('.','%2E');
      const entry=rootRef('users/'+uid+'/activity/'+key);
      const r=await runTransaction(entry,old=>old===null?{action:'solicitud_abono',clientId:p.clientId,collectorId:uid,actorUid:uid,at,createdAt:at,detail:op.reason,payment:p,status:'Pendiente'}:undefined,{applyLocally:false});
      if(!r.committed)throw Error('Ya existe una solicitud pendiente.');
    }else{
      if(currentRole!=='admin'||uid!==EDGAR_UID)throw Error('Solo Edgar puede resolver abonos.');
      await applyCorrection(uid,{...op,at,stamp});
    }
    scheduleRealtimeRefresh();
  });
}
function registerPayment(client,tx){
  return queueWrite(async()=>{
    if(tx.type!=='payment'&&tx.type!=='initial')throw new Error('Selecciona un tipo de pago válido.');
    const owner=client.ownerUid||EDGAR_UID;
    const card=(await get(rootRef(`users/${owner}/clientes/${client.id}`))).val();
    const assigned=card?.currentAssignedCollectorUid||card?.assignedCollectorUid||owner;
    if(!card||(currentRole!=='admin'&&(assigned!==currentUser.uid||tx.collectorId!==currentUser.uid))){
      throw new Error('La tarjeta no está disponible en tu cartera.');
    }
    const movements=allClientMovementEntries(card);
    const existing=movements.find(entry=>entry.movement?.control360Id===tx.id)?.movement;
    if(existing){
      if(sameMovement(existing,movementFromTx(tx,client)))return existing;
      throw new Error('El pago ya existe con datos distintos. Consulta su ticket en el historial.');
    }
    if(card.deleted||card.archivada)throw new Error('La tarjeta está archivada o dada de baja.');
    const pendingCents=movements.reduce((sum,{movement})=>sum+Math.round(safeNum(movement?.monto)*100),0);
    const amountCents=Math.round(tx.amount*100);
    if(!Number.isSafeInteger(amountCents)||amountCents<=0||amountCents>pendingCents){
      throw new Error('El importe debe ser mayor que $0 y no superar el saldo pendiente.');
    }
    const saved=await appendMovement(client,{...tx,previousBalance:pendingCents/100,remainingBalance:(pendingCents-amountCents)/100});
    scheduleRealtimeRefresh();
    return saved;
  });
}
function registerSale(client,sale){
  return queueWrite(async()=>{
    if(currentRole!=='admin')throw new Error('Solo el administrador puede registrar ventas adicionales.');
    const path=`users/${client.ownerUid||EDGAR_UID}/clientes/${client.id}`;
    const card=(await get(rootRef(path))).val();
    if(!card||card.archivada===true||card.deleted===true)throw new Error('La tarjeta ya no está activa.');
    const amount=Math.round(sale.amount*100)/100;
    const tx={id:sale.id,collectorId:currentUser.uid,type:'charge',amount,at:sale.at,note:`Venta adicional: ${sale.product}`};
    await appendMovement(client,tx);
    scheduleRealtimeRefresh();
  });
}
const normalizedFolio=value=>String(value??'').trim().normalize('NFC').toLowerCase();
function requireFolioAdmin(epoch){
  if(epoch!==sessionEpoch||!isAuthenticated||logoutInProgress||currentRole!=='admin'||currentUser?.uid!==EDGAR_UID)
    throw Error('Se requiere una sesión de administrador vigente.');
}
// Share the existing administrative lock with corrections and card creation.
async function withFolioLock(epoch,work){
  requireFolioAdmin(epoch);
  const key=crypto.randomUUID(),path='users/'+EDGAR_UID+'/settings/correctionLocks';
  const mine=rootRef(path+'/'+key),release=onDisconnect(mine);
  await release.remove();
  let acquired=false;
  try{
    requireFolioAdmin(epoch);
    const claim=await runTransaction(rootRef(path),v=>v===null?{[key]:true}:undefined,{applyLocally:false});
    if(!claim.committed)throw Error('Hay otra operación en curso. Inténtalo de nuevo.');
    acquired=true;
    const users=(await get(rootRef('users'))).val();
    requireFolioAdmin(epoch);
    if(!users?.[EDGAR_UID]?.settings?.correctionLocks?.[key])throw Error('Se perdió la reserva. Vuelve a intentarlo.');
    return await work(users,key);
  }finally{
    if(acquired)await set(mine,null);
    release.cancel().catch(()=>{});
  }
}
function checkAvailableFolio(users,value,exceptOwner,exceptId){
  const key=normalizedFolio(value);
  if(!key||String(value).length>40||/[\x00-\x1f\x7f]/.test(value))throw Error('Ingresa un folio válido de hasta 40 caracteres.');
  for(const [owner,u] of Object.entries(users)){
    for(const [id,c] of Object.entries(u?.clientes||{})){
      if(owner===exceptOwner&&id===exceptId)continue;
      if(normalizedFolio(c?.folio)===key)throw Error('Ese folio ya está registrado.');
    }
  }
}
function changeFolio(id,previous,value,pin){
  const epoch=sessionEpoch,folio=String(value??'').trim();
  return queueWrite(async()=>{
    requireFolioAdmin(epoch);
    if(!/^[0-9]{4,8}$/.test(pin)||!await verifyAdminPin(pin))throw Error('PIN de administrador incorrecto.');
    const matches=baseline?.clients?.filter(c=>c.id===id)||[];
    if(matches.length!==1)throw Error('No se pudo identificar una tarjeta única.');
    const owner=matches[0].ownerUid;
    return withFolioLock(epoch,async(users,key)=>{
      const card=users[owner]?.clientes?.[id];
      if(!card||card.deleted||String(card.folio??'')!==previous)throw Error('La tarjeta cambió. Vuelve a abrirla.');
      if(folio===previous)throw Error('Escribe un folio diferente.');
      checkAvailableFolio(users,folio,owner,id);
      const at=new Date().toISOString(),actorUid=EDGAR_UID;
      const entry={id:key,action:'edicion',actorUid,clientId:id,collectorId:card.currentAssignedCollectorUid||owner,at,createdAt:at,
        previousFolio:previous,newFolio:folio,detail:'Cambio de folio de '+previous+' a '+folio};
      requireFolioAdmin(epoch);
      await update(rootRef('users'),{
        [owner+'/clientes/'+id+'/folio']:folio,
        [actorUid+'/activity/'+key]:entry
      });
      scheduleRealtimeRefresh();
      return folio;
    });
  });
}
function registerClient(client,transactions){
  const epoch=sessionEpoch;
  return queueWrite(()=>withFolioLock(epoch,async users=>{
    checkAvailableFolio(users,client.folio,EDGAR_UID,client.id);
    const node={...newClientNode(client,transactions),control360ClientId:client.id,control360CreationId:client.creationId};
    const dest=rootRef(`users/${EDGAR_UID}/clientes/${client.id}`);
    const result=await runTransaction(dest,existing=>existing===null?node:undefined,{applyLocally:false});
    if(!result.committed){
      const existing=result.snapshot.val();
      if(existing?.control360CreationId!==client.creationId)throw new Error(`El folio ${client.folio} ya está registrado.`);
      const fields=['nombre','producto','costo','enganche','abonoSemanal','direccion','telefono','notas','folio','currentAssignedCollectorUid'];
      if(fields.some(key=>existing[key]!==node[key]))throw new Error('El folio ya se guardó con otros datos. Revisa la tarjeta antes de continuar.');
    }
    await set(rootRef(`users/${client.collectorId||EDGAR_UID}/assignedClients/${client.id}`),EDGAR_UID);
    scheduleRealtimeRefresh();
  }));
}
async function derivePinHash(pin,salt){
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pin),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:150000,hash:'SHA-256'},material,256);
  return Array.from(new Uint8Array(bits)).map(b=>b.toString(16).padStart(2,'0')).join('');
}
async function verifyAdminPin(pin){
  if(!isAuthenticated||logoutInProgress||currentRole!=='admin')return false;
  const snap=await get(rootRef(`users/${EDGAR_UID}/settings`));const s=snap.val()||{};
  if(!s.securityPinSalt||!s.securityPinHash){pinConfigured=false;window.MezaFirebase.pinConfigured=false;return false;}
  return (await derivePinHash(pin,s.securityPinSalt))===s.securityPinHash;
}
async function setAdminPin(pin){
  if(!isAuthenticated||logoutInProgress||currentRole!=='admin')throw new Error('Solo el administrador puede configurar el PIN.');
  const bytes=crypto.getRandomValues(new Uint8Array(24));const salt=Array.from(bytes).map(b=>b.toString(16).padStart(2,'0')).join('');
  const hash=await derivePinHash(pin,salt);
  await update(rootRef(`users/${EDGAR_UID}/settings`),{securityPinSalt:salt,securityPinHash:hash,securityPinAlgorithm:'PBKDF2-SHA256',securityPinIterations:150000,securityPinUpdatedAt:new Date().toISOString(),securityPinUpdatedBy:currentUser.email});
  pinConfigured=true;window.MezaFirebase.pinConfigured=true;window.MezaApp?.setPinConfigured(true);
}
async function startLocationShare(){
  if(!isAuthenticated||logoutInProgress||currentRole!=='collector')throw new Error('Solo una cuenta de cobrador puede compartir su ubicación.');
  if(!navigator.geolocation)throw new Error('Este dispositivo no ofrece geolocalización.');
  if(locationWatch!==null)return;
  locationSharing=true;window.MezaFirebase.locationSharing=true;
  await update(rootRef(`users/${currentUser.uid}/location`),{email:currentUser.email,sharing:true,startedAt:new Date().toISOString()});
  locationWatch=navigator.geolocation.watchPosition(async pos=>{
    try{await update(rootRef(`users/${currentUser.uid}/location`),{email:currentUser.email,sharing:true,lat:pos.coords.latitude,lng:pos.coords.longitude,accuracy:pos.coords.accuracy,updatedAt:new Date().toISOString()});}
    catch(e){toast('No se pudo actualizar GPS: '+e.message,'error');}
  },err=>{locationSharing=false;window.MezaFirebase.locationSharing=false;update(rootRef(`users/${currentUser.uid}/location`),{sharing:false,locationError:err.message,stoppedAt:new Date().toISOString()}).catch(()=>{});toast('No se pudo obtener GPS: '+err.message,'warning');},{enableHighAccuracy:true,maximumAge:10000,timeout:20000});
  toast('Compartición de ubicación activada mientras la página esté abierta.','success');
}
async function stopLocationShare(){
  if(locationWatch!==null){navigator.geolocation.clearWatch(locationWatch);locationWatch=null;}
  locationSharing=false;window.MezaFirebase.locationSharing=false;
  if(currentUser&&currentRole==='collector')await update(rootRef(`users/${currentUser.uid}/location`),{sharing:false,stoppedAt:new Date().toISOString()});
  toast('Compartición de ubicación detenida.','success');
}
function clearPassword(){const field=$('#firebaseLoginPassword');if(field)field.value='';}
function resetClientSession(message){
  isAuthenticated=false;sessionEpoch++;stopRealtime();
  if(locationWatch!==null){try{navigator.geolocation?.clearWatch(locationWatch);}catch{}locationWatch=null;}
  currentUser=null;currentRole=null;ownerUid=EDGAR_UID;baseline=null;pinConfigured=false;locationSharing=false;
  showGate(message);window.MezaApp?.clearSessionData?.();clearPassword();
}
async function logout(){
  if(logoutInProgress)return;
  logoutInProgress=true;authReady=false;
  showGate('Cerrando sesión de forma segura…');setBusy(true);stopRealtime();
  let message='Sesión cerrada. Ingresa correo y contraseña para volver a entrar.';
  try{
    try{await saveChain;}catch(e){message='Sesión cerrada. Un cambio no pudo sincronizarse; verifica los movimientos al volver a entrar.';}
    if(locationWatch!==null){try{await Promise.race([stopLocationShare(),new Promise(resolve=>setTimeout(resolve,1500))]);}catch{}}
    resetClientSession(message);
    const remember=$('#rememberSession');if(remember)remember.checked=false;
    if(auth)await signOut(auth);
    authReady=true;status('SESIÓN CERRADA',false);
  }catch(e){
    resetClientSession('El acceso está bloqueado. Recarga la página para finalizar el cierre de sesión.');
    status('SESIÓN CERRADA',false);
  }finally{logoutInProgress=false;setBusy(!authReady);}
}
function showGate(message){window.MezaApp?.setGateVisible(true);window.MezaApp?.setGateMessage(message);}
function setBusy(busy){
  const button=$('#firebaseLoginButton');if(button){button.disabled=busy;button.textContent=busy?'Validando…':'Iniciar sesión';}
  const reset=$('#firebaseResetButton');if(reset)reset.disabled=busy;
}
async function prepareAuthentication(){
  authReady=false;setBusy(true);showGate('Verificando sesión…');
  try{
    await auth.authStateReady();
    const saved=auth.currentUser;
    if(saved){
      loginInProgress=true;
      const attempt=++sessionEpoch;
      try{
        await activateUser(saved,attempt);
      }catch(e){
        resetClientSession(friendlyAuthError(e));
        if(auth.currentUser?.uid===saved.uid)await signOut(auth);
      }finally{loginInProgress=false;}
    }else resetClientSession('Ingresa tu correo y contraseña para abrir tu cartera.');
    onAuthStateChanged(auth,user=>{
      if(logoutInProgress||loginInProgress)return;
      if(isAuthenticated&&user?.uid===currentUser?.uid)return;
      if(user){void logout();return;}
      if(isAuthenticated){resetClientSession('Tu sesión terminó. Vuelve a iniciar sesión.');status('SESIÓN CERRADA',false);}
    });
    authReady=true;if(!isAuthenticated)status('SESIÓN CERRADA',false);setBusy(false);
  }catch(e){
    resetClientSession('No se pudo preparar el acceso seguro. Recarga la página e inténtalo de nuevo.');
    status('ERROR DE AUTENTICACIÓN',false);setBusy(true);
  }
}
async function submitLogin(event){
  event.preventDefault();
  if(!authReady||!auth||loginInProgress||logoutInProgress||isAuthenticated)return;
  if(queuedWrites||localWriteInProgress){showGate('Aún se está finalizando la sesión anterior. Inténtalo nuevamente.');return;}
  const email=$('#firebaseLoginEmail')?.value.trim()||'',password=$('#firebaseLoginPassword')?.value||'';
  if(!email||!password)return showGate('Escribe correo y contraseña.');
  loginInProgress=true;const attempt=++sessionEpoch;
  setBusy(true);showGate('Verificando cuenta y contraseña…');
  try{
    const remember=$('#rememberSession')?.checked;
    await setPersistence(auth,remember?browserLocalPersistence:inMemoryPersistence);
    const credential=await signInWithEmailAndPassword(auth,email,password);
    clearPassword();assertLoginAttempt(credential.user,attempt);
    showGate('Cargando cartera y permisos…');await activateUser(credential.user,attempt);
  }catch(e){
    resetClientSession(friendlyAuthError(e));status('ACCESO NO AUTORIZADO',false);
    try{if(auth.currentUser)await signOut(auth);}catch{authReady=false;showGate('El acceso está bloqueado. Recarga la página e inténtalo de nuevo.');}
  }finally{clearPassword();loginInProgress=false;setBusy(!authReady);}
}
function friendlyAuthError(error){
  const code=error?.code||'';
  const messages={
    'auth/unauthorized-domain':'Este dominio no está autorizado en Firebase Authentication. En Firebase Console > Authentication > Settings > Authorized domains agrega novedadesmeza.site y www.novedadesmeza.site.',
    'auth/invalid-credential':'Correo o contraseña incorrectos. Verifica los datos e inténtalo de nuevo.',
    'auth/invalid-email':'El correo electrónico no tiene un formato válido.',
    'auth/user-disabled':'Esta cuenta está deshabilitada. Contacta al administrador.',
    'auth/too-many-requests':'Firebase bloqueó temporalmente los intentos. Espera unos minutos e inténtalo de nuevo.',
    'auth/network-request-failed':'No se pudo conectar con Firebase. Revisa tu conexión e inténtalo otra vez.',
    'auth/operation-not-allowed':'El acceso por correo y contraseña no está habilitado. Actívalo en Firebase Authentication > Método de acceso.',
    'auth/invalid-api-key':'La configuración de Firebase no es válida. Revisa firebase-config.js.'
  };
  return messages[code]||`No se pudo iniciar sesión${code?` (${code})`:''}: ${error?.message||'Error desconocido.'}`;
}


window.MezaFirebase={get isAuthenticated(){return isAuthenticated&&!logoutInProgress;},get pinConfigured(){return pinConfigured;},set pinConfigured(v){pinConfigured=!!v;},get locationSharing(){return locationSharing;},set locationSharing(v){locationSharing=!!v;},get role(){return currentRole;},get uid(){return currentUser?.uid||'';},get ownerUid(){return ownerUid;},queueSync,correctPayment,paymentSnapshot,identicalPayment,registerPayment,registerSale,registerClient,changeFolio,verifyAdminPin,setAdminPin,startLocationShare,stopLocationShare,logout};

window.MezaApp?.setLoginLogo();
setBusy(true);
if(!configReady){showGate('Falta completar firebase-config.js con la configuración de la aplicación web de Firebase.');status('CONFIGURACIÓN PENDIENTE',false);}
else{
  try{app=initializeApp(firebaseConfig);auth=getAuth(app);db=getDatabase(app);void prepareAuthentication();}
  catch(e){showGate('No se pudo inicializar Firebase: '+e.message);status('ERROR FIREBASE',false);}
}
$('#firebaseLoginForm')?.addEventListener('submit',submitLogin);
$('#firebaseResetButton')?.addEventListener('click',async event=>{
  const button=event.currentTarget;
  if(!authReady||loginInProgress||logoutInProgress||isAuthenticated||!auth||button.disabled)return;
  const input=$('#firebaseLoginEmail'),email=input?.value.trim()||'';
  if(!email||!input.checkValidity()){
    input?.focus();
    return showGate('Escribe el correo de tu cuenta de Control 360 para recibir el enlace.');
  }
  const previousLanguage=auth.languageCode,attempt=sessionEpoch;
  const result='Si el correo está registrado en Control 360, recibirás un enlace para crear una nueva contraseña. Revisa también la carpeta de correo no deseado.';
  const stillHere=()=>attempt===sessionEpoch&&authReady&&!isAuthenticated&&!loginInProgress&&!logoutInProgress;
  button.disabled=true;
  showGate('Solicitando el enlace de recuperación…');
  try{
    auth.languageCode='es';
    await sendPasswordResetEmail(auth,email);
    if(stillHere())showGate(result);
  }catch(e){
    if(stillHere()){
      if(e?.code==='auth/user-not-found'||e?.code==='auth/user-disabled')showGate(result);
      else if(['auth/invalid-email','auth/network-request-failed','auth/too-many-requests'].includes(e?.code))showGate(friendlyAuthError(e));
      else showGate('No se pudo solicitar el enlace. Inténtalo de nuevo en unos minutos.');
    }
  }finally{
    auth.languageCode=previousLanguage;
    if(stillHere())button.disabled=false;
  }
});

// Do not restore an unlocked screen from the browser's back/forward cache.
window.addEventListener('pagehide',event=>{
  if(event.persisted){authReady=false;showGate('Verificación de sesión requerida.');setBusy(true);}
});
window.addEventListener('pageshow',event=>{
  if(event.persisted){showGate('Verificación de sesión requerida.');window.location.reload();}
});
