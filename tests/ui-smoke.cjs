// Pruebas locales de interfaz sin credenciales, red ni escrituras a Firebase.
(function runSmokeTests() {
 const fs=require('node:fs');
 const vm=require('node:vm');
 const assert=require('node:assert/strict');
 const path=require('node:path');
 const root=path.resolve(__dirname,'..');
 const html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const runtime=fs.readFileSync(path.join(root,'firebase-runtime.js'),'utf8');
 const config=fs.readFileSync(path.join(root,'firebase-config.js'),'utf8');
 const inline=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(inline,'No se encontró el script principal del HTML.');
 assert.ok(/export const firebaseConfig/.test(config),'Configuración Firebase ausente.');
 assert.ok(/onAuthStateChanged/.test(runtime),'El runtime no incluye Authentication.');
 assert.ok(!/simulación local|modo demo/i.test(inline),'Se encontraron mensajes del modo demostración.');
 for(const helper of ['btn','barChart','filteredCollectors','applyBranding']){
  assert.ok(new RegExp(`(?:const|function)\\s+${helper}\\s*(?:=|\\()`).test(inline),`Falta la función ${helper}.`);
 }
 new vm.Script(inline,{filename:'index.html:inline'});
 const marker="if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();";
 assert.ok(inline.includes(marker),'No se encontró el arranque controlado para pruebas.');
 const injected=inline.replace(marker,"window.__qa={setData(value){data=value;ensureDataShape();},setState(value){Object.assign(state,value);},render,barChart,filteredCollectors,applyBranding,paid,lastPayment,allTx,allActivities,clientStatus,routeAddress,routePortfolio,routeWeek,orderDay,routeSequence,routePlaces,routeDirections};\n"+marker);
 const elements=new Map();
 function element(){
  return {
   innerHTML:'',textContent:'',src:'',title:'',value:'',disabled:false,style:{},
   dataset:{},classList:{add(){},remove(){},toggle(){return false;},contains(){return false;}},
   focus(){},remove(){},setAttribute(){},getAttribute(){return '';},
   querySelector(){return null;},querySelectorAll(){return []},
   addEventListener(){},appendChild(){},scrollIntoView(){},select(){},
   getBoundingClientRect(){return {width:900,height:600,top:0,left:0}}
  };
 }
 const document={
  readyState:'loading',title:'',documentElement:{dataset:{theme:'light'}},
  body:{style:{},dataset:{},classList:{toggle(){return false;}}},
  addEventListener(){},createElement:element,
  querySelector(selector){
   if(!elements.has(selector))elements.set(selector,element());
   return elements.get(selector);
  },
  querySelectorAll(){return []}
 };
 let mobile=false;
 const window={
  matchMedia:()=>({matches:mobile}),
  MezaFirebase:{isAuthenticated:true,pinConfigured:false,locationSharing:false},
  scrollTo(){},addEventListener(){},location:{href:'https://example.invalid/'}
 };
 const sandbox={window,document,console,setTimeout(){return 0;},setInterval(){return 0;},
   clearTimeout(){},clearInterval(){},navigator:{},location:window.location};
 vm.createContext(sandbox);
 vm.runInContext(injected,sandbox,{filename:'index.html:inline',timeout:10000});
 const qa=window.__qa;
 assert.ok(qa,'No se expusieron las funciones de prueba.');
 const d=new Date(),pad=n=>String(n).padStart(2,'0');
 const today=`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
 const collector={id:'test-collector',name:'Cobrador de prueba',email:'test@example.invalid',
  role:'Cobrador',access:'active',gps:'offline',lastSeenMin:0,hasLocation:false,lat:null,lng:null,
  route:'Ruta uno',zone:'Sin ubicación',shift:'Matutino',phone:'',color:'#957152'};
 const client={id:'test-client',name:'Cliente de prueba',folio:'TEST-001',item:'Sala',
  total:1000,down:100,weekly:100,collectorId:collector.id,address:'Sin dirección',
  createdAt:today,archived:false,deleted:false,notes:'',phone:''};
 const tx={id:'test-tx',clientId:client.id,collectorId:collector.id,type:'payment',
  amount:100,at:today+'T12:00:00',method:'efectivo',note:''};
 qa.setData({collectors:[collector],clients:[client],tx:[tx],tasks:[],audit:[],
  meta:{version:5,created:Date.now(),brand:{name:'Novedades Meza',tag:'CONTROL 360',
   tagline:'Panel de cobranza',adminName:'Edgar Meza',adminRole:'Administrador'},security:{pinConfigured:false}}});
 const adminViews=['dashboard','operations','routes','clients','cash','collectors','collectorProfile','gps','activity','reports','settings'];
 for(const view of adminViews){
  qa.setState({roleMode:'admin',activeCollectorId:'edgar-test',view,
   collectorId:collector.id});
  assert.doesNotThrow(()=>qa.render(),`Fallo renderizando vista ${view}.`);
 }
 const collectorViews=['dashboard','operations','routes','clients'];
 for(const view of collectorViews){
  qa.setState({roleMode:'collector',activeCollectorId:collector.id,view});
  assert.doesNotThrow(()=>qa.render(),`Fallo en vista de cobrador ${view}.`);
 }
 qa.setState({collectorFilter:'all',collectorSearch:'',collectorSort:'name'});
 assert.equal(qa.filteredCollectors().length,1,'La lista de cobradores no responde.');
 qa.setState({collectorFilter:'gps'});
 assert.equal(qa.filteredCollectors().length,0,'El filtro GPS no responde.');
 qa.setState({collectorFilter:'all'});
 assert.ok(qa.barChart(7).includes('chart-bar'),'El gráfico de pagos no se genera.');
 qa.applyBranding();
 assert.equal(elements.get('#brandTagSide').textContent,'CONTROL 360','No se aplicó el branding.');
 // Rutas de cobranza. Datos inventados para dos carteras y dos semanas.
 const {routeAddress,routePortfolio,routeWeek,orderDay,routeSequence,routePlaces,routeDirections}=qa;
 const weekdays=routeWeek('2026-12-24');
 assert.equal(weekdays.join(','),'2026-12-21,2026-12-22,2026-12-23,2026-12-24,2026-12-25');
 assert.equal(routeWeek('2026-12-26')[0],'2026-12-28');
 assert.equal(routeWeek('2026-12-27',true)[0],'2027-01-04');
 assert.equal(routeAddress('Av. Manzanillo 22, Barra de Navidad, Jalisco').place.name,'Barra de Navidad');
 assert.equal(routeAddress('Av. Manzanillo 22'),null);
 assert.equal(routeAddress('Calle de prueba, Manzanillo, Colima').place.name,'Manzanillo');
 assert.equal(routeAddress('Calle de prueba #2, EL CHAVARIN, Manzanillo').place.name,'El Chavarín');
 assert.equal(routeAddress('Calle uno 2, Cihuatln').place.name,'Cihuatlán');
 assert.equal(routeAddress('Carretera Melaque Cihuatlán'),null);
 assert.equal(routeAddress('Sin referencia'),null);
 assert.equal(routeAddress('Villa Obregón, San Patricio Melaque').destination,'');
 const places=routePlaces.slice(0,2);
 for(const start of places)assert.equal(routeSequence(places,start)[0],start);
 const accounts=Array.from({length:60},(_,i)=>({...client,id:'r-'+i,folio:i,name:'Ejemplo '+i,address:'Calle Ejemplo '+String.fromCharCode(65+i%12)+' '+(1+i)+', '+routePlaces[i%6].name}));
 const unclear={...client,id:'unknown',address:'<img> sin localidad'};
 const other={...client,id:'other',collectorId:'different',name:'Cartera ajena',address:'Otra 3, Cihuatlán'};
 const routeData={collectors:[collector,{...collector,id:'different'}],clients:[...accounts,other,unclear,
  {...accounts[0],id:'removed',deleted:true},{...accounts[1],id:'archive',archived:true},{...accounts[2],id:'paid',total:0}],
  tx:[],tasks:[],audit:[],meta:{}};
 qa.setData(routeData);qa.setState({view:'routes',roleMode:'collector',activeCollectorId:collector.id,routeUser:'different'});
 const plan=()=>routePortfolio(collector.id,weekdays),before=plan();
 assert.equal(before.review.length,1);assert.equal(before.active,61);
 assert.equal(routePortfolio('different',weekdays).active,0);
 assert.ok(before.days.every(list=>list.length>0));
 const byId=p=>new Map(p.days.flat().map(r=>[r.c.id,r.day]));
 const assigned=byId(before);
 assert.equal(assigned.size,60);assert.equal(before.days.flat().length,60);
 for(const c of accounts.slice(12))assert.equal(assigned.get(c.id),assigned.get('r-'+c.folio%12));
 const first=orderDay(before.days[0],null);
 const url=routeDirections(first);
 assert.match(url,/google.com\/maps\/dir/);assert.match(url,/waypoints=/);
 assert.doesNotMatch(url,/clientId|saldo|TEST-001|collectorId/);
 assert.equal(routeDirections([before.review[0]]),'');
 routeData.tx.push({clientId:'r-0',type:'payment',amount:1000,at:weekdays[0]+'T09:00:00'},
   {clientId:'r-1',type:'payment',amount:10,at:weekdays[0]+'T10:00:00'});
 routeData.audit.push({clientId:'r-2',collectorId:collector.id,action:'visita',at:weekdays[1]+'T08:00:00'});
 const after=plan();
 assert.equal(byId(after).has('r-0'),false);
 for(const r of after.days.flat())assert.equal(assigned.get(r.c.id),r.day);
 assert.deepEqual(Array.from(after.days.flat().filter(r=>r.done),r=>r.c.id).sort(),['r-1','r-2']);
 const visit={type:'visita',collectorId:collector.id,due:weekdays[3],status:'pending'};
 routeData.tasks.push({...visit,id:'late',time:'16:00',clientId:'r-3'},
  {...visit,id:'early',time:'09:00',clientId:'r-4'},{...visit,id:'second',time:'10:00',clientId:'r-4'},
  {...visit,id:'weekend',time:'08:00',clientId:'r-5',due:'2026-12-26'});
 const timed=plan();
 assert.equal(timed.weekend,1);
 assert.equal(timed.days.flat().length,59);
 assert.equal(orderDay(timed.days[3],null).slice(0,2).map(r=>r.c.id).join(','),'r-4,r-3');
 const nextWeek=routePortfolio(collector.id,routeWeek('2026-12-24',true));
 assert.equal(nextWeek.days.flat().filter(r=>r.done||r.task).length,0);
 qa.setState({routeFilter:'review'});qa.render();
 assert.match(elements.get('#view').innerHTML,/&lt;img&gt; sin localidad/);
 assert.doesNotMatch(elements.get('#view').innerHTML,/Cartera ajena|Corregir dirección|google.com\/maps/);
 qa.setState({roleMode:'admin',routeUser:'different',routeDay:0,routeFilter:'pending'});qa.render();
 assert.match(elements.get('#view').innerHTML,/Cartera ajena/);
 assert.match(elements.get('#view').innerHTML,/id="routeUser"/);
 console.log('CONTROL360_DAILY_ROUTES_TESTS_PASSED');
 // Regression: 515 clients / 4834 transactions, never connect to the real database.
 const manyClients=Array.from({length:515},(_,i)=>({
  ...client,id:'synthetic-'+i,folio:'TEST-'+String(i+1),name:'Cliente '+i,
  total:5000,down:0,collectorId:collector.id,archived:false,deleted:false
 }));
 const manyTx=Array.from({length:4834},(_,i)=>({
  id:'synthetic-tx-'+i,clientId:manyClients[i%515].id,collectorId:collector.id,
  type:i%7===0?'charge':'payment',amount:i%7===0?5000:125,
  at:today+'T12:00:00',method:'efectivo'
 }));
 qa.setData({collectors:[collector],clients:manyClients,tx:manyTx,audit:[],tasks:[],
  meta:{version:5,created:Date.now(),brand:{name:'Novedades Meza',tag:'CONTROL 360',
   tagline:'Cobranza',adminName:'Edgar Meza',adminRole:'Administrador'},security:{pinConfigured:false}}});
 qa.setState({view:'clients',roleMode:'admin',activeCollectorId:'edgar-test',
  clientFilter:'all',searchClient:'',clientCollectorSearch:'all',clientPage:0});
 const startedAt=Date.now();
 qa.render();
 const renderMs=Date.now()-startedAt;
 assert.equal((elements.get('#clientsRows').innerHTML.match(/data-action="client-detail"/g)||[]).length,80,'La página inicial debe mostrar 80 clientes.');
 assert.match(elements.get('#clientsPagination').innerHTML,/1–80 de 515 clientes/,'La paginación debe indicar el total.');
 qa.setState({clientPage:1});
 qa.render();
 assert.equal((elements.get('#clientsRows').innerHTML.match(/data-action="client-detail"/g)||[]).length,80,'La segunda página debe conservar el límite de 80 clientes.');
 assert.match(elements.get('#clientsPagination').innerHTML,/81–160 de 515 clientes/,'La segunda página debe mostrar el rango correcto.');
 assert.ok(elements.get('#clientsRows').innerHTML.includes('TEST-81'),'La segunda página debe incluir el siguiente cliente.');
 mobile=true;
 qa.setState({clientPage:0});
 qa.render();
 assert.equal((elements.get('#clientsRows').innerHTML.match(/data-action="client-detail"/g)||[]).length,24,'En móvil deben mostrarse 24 clientes.');
 assert.match(elements.get('#clientsPagination').innerHTML,/1–24 de 515 clientes/,'La paginación móvil debe indicar el total.');
 assert.match(elements.get('#clientsRows').innerHTML,/data-label="Saldo"/,'Las tarjetas deben mostrar etiquetas en móvil.');
 qa.setState({clientPage:21});qa.render();
 assert.equal((elements.get('#clientsRows').innerHTML.match(/data-action="client-detail"/g)||[]).length,11,'La última página debe conservar los clientes restantes.');
 assert.match(elements.get('#clientsPagination').innerHTML,/505–515 de 515 clientes/,'Debe ser posible acceder a toda la cartera.');
 assert.ok(html.includes('id="mobilePageTitle"')&&html.includes('data-action="mobile-menu"')&&html.includes('id="mobileConnectionStatus"'),'Navegación y conexión móvil ausentes.');
 assert.ok(html.includes('id="mobileNav" aria-label="Navegación rápida" hidden'),'El menú móvil debe estar oculto antes de autenticar.');
 const firstId=manyClients[0].id;
 const previousPaid=qa.paid(firstId);
 const originalTxCount=qa.allTx().length;
 manyTx.push({id:'new-payment-check',clientId:firstId,collectorId:collector.id,type:'payment',amount:50,at:today+'T14:00:00'});
 assert.equal(qa.paid(firstId),previousPaid+50,'La caché de abonos debe actualizarse tras un nuevo pago.');
 assert.equal(qa.allTx().length,originalTxCount+1,'El historial debe conservar los movimientos y el nuevo abono.');
 assert.equal(qa.allActivities().length,4835,'La bitácora debe actualizarse al agregarse movimientos.');
 console.log('CONTROL360_LARGE_LEDGER_TESTS_PASSED: '+renderMs+' ms para 80 filas con 515 clientes y 4834 movimientos; paginación y cambios de saldo OK.');
 console.log('CONTROL360_UI_SMOKE_TESTS_PASSED');
 console.log(`Pantallas administrador: ${adminViews.length}; cobrador: ${collectorViews.length}`);
 console.log('Funciones comprobadas: btn, barChart, filteredCollectors, applyBranding');
 console.log('Solo datos de prueba en memoria. Firebase NO modificado.');
})();


// Comprueba que boot() realmente registra los eventos y que los clicks delegados se ejecutan.
(function runClickInteractionSmokeTest(){
 const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
 const root=path.resolve(__dirname,'..'),html=fs.readFileSync(path.join(root,'index.html'),'utf8');
 const inline=html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
 assert.ok(inline,'Script principal ausente para prueba de interacción.');
 const marker="if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot,{once:true});else boot();";
 const injected=inline.replace(marker,"window.__interactionQA={getView:()=>state.view};\n"+marker);
 const handlers={},elements=new Map();
 function makeElement(){
  const classes=new Set();
  return {innerHTML:'',textContent:'',src:'',title:'',value:'',disabled:false,style:{},dataset:{},
   classList:{add(...v){v.forEach(x=>classes.add(x));},remove(...v){v.forEach(x=>classes.delete(x));},toggle(v){if(classes.has(v)){classes.delete(v);return false;}classes.add(v);return true;},contains(v){return classes.has(v);}},
   focus(){},remove(){},setAttribute(){},getAttribute(){return '';},querySelector(){return makeElement();},querySelectorAll(){return [];},
   addEventListener(){},appendChild(){},scrollIntoView(){},select(){},getBoundingClientRect(){return {width:900,height:600,top:0,left:0};}
  };
 }
 const document={readyState:'complete',title:'',documentElement:{dataset:{theme:'light'}},body:{style:{},dataset:{},classList:makeElement().classList},
  addEventListener(name,fn){(handlers[name]??=[]).push(fn);},createElement:makeElement,
  querySelector(q){if(!elements.has(q))elements.set(q,makeElement());return elements.get(q);},querySelectorAll(){return [];}};
 const localStorage={getItem(){return 'light';},setItem(){}};
 const window={MezaFirebase:{isAuthenticated:true,pinConfigured:false,locationSharing:false},scrollTo(){},addEventListener(){},location:{href:'https://example.invalid/'}};
 const sandbox={window,document,localStorage,console,setTimeout(){return 0;},setInterval(){return 0;},clearTimeout(){},clearInterval(){},navigator:{},location:window.location};
 vm.createContext(sandbox);
 vm.runInContext(injected,sandbox,{filename:'index.html:boot-interaction',timeout:10000});
 const click=(handlers.click||[])[0];
 assert.equal(typeof click,'function','boot() no registró el listener global de click.');
 const themeButton={dataset:{action:'theme-toggle'},closest(selector){return selector==='[data-action]'?this:null;}};
 click({target:themeButton});
 assert.equal(document.documentElement.dataset.theme,'dark','El click de acción no ejecutó theme-toggle.');
 const clientsButton={dataset:{view:'clients'},closest(selector){return selector==='[data-view]'?this:null;}};
 click({target:clientsButton});
 assert.equal(window.__interactionQA.getView(),'clients','El click de navegación no abrió Clientes.');
 assert.equal(elements.get('#breadCurrent').textContent,'Clientes y cartera','La vista no se actualizó después del click.');
 assert.equal(elements.get('#mobilePageTitle').textContent,'Clientes y cartera','El encabezado móvil no se actualizó.');
 const moreButton={dataset:{action:'mobile-menu'},closest(selector){return selector==='[data-action]'?this:null;}};click({target:moreButton});assert.ok(elements.get('#sidebar').classList.contains('open'),'El botón Más debe abrir todas las secciones.');
 // La campana no debe ser otro botón de navegación a la agenda.
 const bellTag=html.match(/<button[^>]*id="opsAlertBtn"[^>]*>/)?.[0]||'';
 assert.match(bellTag,/data-action="open-alerts"/);assert.doesNotMatch(bellTag,/data-view=/);
 const node=q=>document.querySelector(q),dialog=node('#opsAlertDialog'),rows=node('#opsAlertRows'),query=node('#opsAlertSearch');
 dialog.showModal=()=>{dialog.open=true;};dialog.close=()=>{dialog.open=false;};
 function trigger(action,extras={}){
  const target={dataset:{action,...extras},closest(q){return q==='[data-action]'?this:null;}};
  click({target});
 }
 const sampleUser={id:'agent-b',name:'Equipo de prueba',role:'Cobrador',access:'active',gps:'offline',route:'Centro',color:'#555'};
 const sampleClients=Array.from({length:107},(_,i)=>({id:'case-'+i,folio:String(i+1).padStart(2,'0'),name:i===0?'Ángeles <Prueba>':'Cliente '+i,total:600,down:0,weekly:60,collectorId:i===0?'agent-b':'other',createdAt:'2025-01-01'}));
 const lateTask={id:'old-visit',collectorId:'other',clientId:'case-3',title:'Visita de prueba',due:'2025-01-01',status:'pending',time:'09:00'};
 const fixture={collectors:[sampleUser],clients:[...sampleClients,{...sampleClients[0],id:'arch',archived:true},{...sampleClients[0],id:'del',deleted:true}],tasks:[lateTask],tx:[],audit:[],meta:{}};
 const load=(role,user,record=fixture)=>window.MezaApp.applyRemoteData(record,role,user);
 const search=value=>{query.id='opsAlertSearch';query.value=value;handlers.input[0]({target:query});};
 load('admin','test-admin');trigger('open-alerts');
 assert.ok(dialog.open);assert.equal(window.__interactionQA.getView(),'clients');
 assert.equal(node('#opsAlertBadge').textContent,'99+');assert.equal(node('#opsAlertTotal').textContent,'109');
 assert.equal(node('#opsAlertRange').textContent,'1–20 de 109');
 assert.match(rows.innerHTML,/data-action="task-edit"/);
 trigger('page-alerts',{value:'1'});assert.equal(node('#opsAlertRange').textContent,'21–40 de 109');
 trigger('filter-alerts',{value:'client'});assert.equal(node('#opsAlertRange').textContent,'1–20 de 107');
 for(let i=0;i<5;i++)trigger('page-alerts',{value:'1'});
 assert.equal(node('#opsAlertRange').textContent,'101–107 de 107');assert.equal(node('#opsAlertNext').disabled,true);
 search('1');assert.equal(node('#opsAlertRange').textContent,'1–1 de 1');
 search('angeles');assert.match(rows.innerHTML,/Ángeles &lt;Prueba&gt;/);assert.doesNotMatch(rows.innerHTML,/<Prueba>/);
 search('inexistente');assert.match(rows.innerHTML,/Sin resultados/);search('');
 trigger('filter-alerts',{value:'gps'});assert.match(rows.innerHTML,/data-action="gps-focus"/);
 trigger('go-operations',{alertLink:'true'});assert.equal(dialog.open,false);assert.equal(window.__interactionQA.getView(),'operations');
 assert.match(node('#view').innerHTML,/Ver todas las notificaciones/);
 trigger('open-alerts');assert.ok(dialog.open);trigger('close-alerts');assert.equal(dialog.open,false);
 load('collector','agent-b');trigger('open-alerts');
 assert.equal(node('#opsAlertTotal').textContent,'1');assert.equal(node('#opsAlertGps').hidden,true);
 assert.match(rows.innerHTML,/data-id="case-0"/);assert.doesNotMatch(rows.innerHTML,/gps-focus|task-edit|Cliente 1/);
 trigger('client-detail',{id:'case-0',alertLink:'true'});
 assert.ok(!dialog.open&&node('#detailDrawer').classList.contains('show'));trigger('close-drawer');
 trigger('open-alerts');load('collector','agent-b',{...fixture,clients:[]});
 assert.match(rows.innerHTML,/No hay notificaciones pendientes/);
 window.MezaApp.clearSessionData();assert.ok(!dialog.open);assert.equal(rows.innerHTML,'');
 const routesFixture={...fixture,clients:[{...sampleClients[0],address:'Prueba 1, Melaque'},{...sampleClients[1],address:'Ejemplo 2, Jaluco'}]};
 load('collector','agent-b',routesFixture);trigger('go-routes');
 assert.equal(window.__interactionQA.getView(),'routes');trigger('route-day',{value:'0'});
 assert.match(node('#view').innerHTML,/Prueba 1, Melaque/);
 assert.doesNotMatch(node('#view').innerHTML,/Ejemplo 2, Jaluco/);
 trigger('route-visit',{id:'case-0'});
 assert.equal(node('#visitClient').value,'case-0');trigger('close-modal');
 trigger('route-filter',{value:'review'});assert.match(node('#view').innerHTML,/Todas las localidades/);
 trigger('route-day',{value:'4'});assert.match(node('#view').innerHTML,/Viernes ·/);
 trigger('go-operations');assert.match(node('#view').innerHTML,/route-kpi/);
 window.MezaApp.clearSessionData();assert.equal(node('#view').innerHTML,'');
 console.log('CONTROL360_ALERTS_TESTS_PASSED');
 console.log('CONTROL360_CLICK_INTERACTION_TESTS_PASSED');
})();
