'use strict';
const $ = id => document.getElementById(id);
const {HEAD, MASTER, PERIOD, queries, frame, decoder} = Robooter;
const clock=()=>performance.now();
const format=(n,d=1)=>n.toLocaleString('fr-FR',{maximumFractionDigits:d});
const show=(id,value)=>{ if ($(id).textContent!==value) $(id).textContent=value; };
const uuid=n=>'6940000'+n+'-b5a3-f393-e0a9-e50e24dcca99';
const batteryService='0000180f-0000-1000-8000-00805f9b34fb';
const batteryLevel='00002a19-0000-1000-8000-00805f9b34fb';
let session=null, report=null, pending=null, toastTimer, maxKm=0;
const storageKey='monRobooter.e60gt.km';
const tripKey='monRobooter.e60gt.distances';
const distances={base:0,total:0,trip:0};
let savedLocally=true, lastSave=0;
try {
  const saved=JSON.parse(localStorage.getItem(tripKey));
  if (saved && Object.keys(distances).every(k=>Number.isFinite(saved[k]) && saved[k]>=0)
      && saved.total>=saved.trip) Object.assign(distances,{base:saved.base,total:saved.total,trip:saved.trip});
} catch { savedLocally=false; }
function saveKm() {
  try { localStorage.setItem(tripKey,JSON.stringify(distances)); savedLocally=true; }
  catch { savedLocally=false; }
  lastSave=clock();
}
$('baseKm').value=distances.base;
$('baseForm').onsubmit=e=>{
  e.preventDefault();
  const n=Number($('baseKm').value);
  if (!Number.isFinite(n) || n<0 || n>999999) return;
  distances.base=n;
  saveKm(); render();
  notify(savedLocally?'Kilométrage antérieur enregistré.':'Stockage local indisponible.');
};
$('newTrip').onclick=()=>{
  if (!window.confirm('Remettre le trajet à zéro et conserver le cumul ?')) return;
  distances.trip=0;
  if (session) session.resetAt=clock();
  saveKm(); render();
};
try { maxKm=Number(localStorage.getItem(storageKey)); } catch {}
if (!(maxKm>0 && maxKm<=200)) maxKm=0;
$('km').value=maxKm || '';
$('rangeForm').onsubmit=e=>{
  e.preventDefault();
  const n=Number($('km').value);
  if (!(n>0 && n<=200)) return;
  maxKm=n;
  try {
    localStorage.setItem(storageKey,String(n));
    show('saved','Enregistré sur cet appareil.');
    $('rangeDetails').open=false;
    notify('Autonomie enregistrée sur cet appareil.');
  } catch { show('saved','Enregistré pour cette session seulement.'); }
  render();
};
function notify(message) {
  show('notice',message);
  $('notice').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>$('notice').hidden=true,5000);
}
function status(text,state,message) {
  show('badge',text);
  $('badge').dataset.state=state;
  show('message',message);
}
function log(s,text) {
  s.history.push(format((clock()-s.start)/1000)+' s · '+text);
  if (s.history.length>36) s.history.splice(8,1);
  diagnostic();
}
function diagnostic() {
  const s=report;
  const lines=['Mon Robooter v4 · BLE '+(navigator.bluetooth?.requestDevice?'disponible':'indisponible')];
  if (s) lines.push(...s.history,'Envois '+s.sent+' · Notifications '+s.received+' · Messages '+s.frames,
    'Rejets '+JSON.stringify(s.rejected),'En-têtes reçus (nœud/commande/taille × nombre)',
    ...Object.entries(s.headers).slice(0,40).map(([k,v])=>k+' × '+v));
  if (document.activeElement!==$('log')) $('log').value=lines.join('\n');
}
$('copy').onclick=async()=>{
  diagnostic();
  try {
    await navigator.clipboard.writeText($('log').value);
    show('copied','Diagnostic copié.');
  } catch {
    $('log').focus(); $('log').select();
    $('log').setSelectionRange(0,$('log').value.length);
    show('copied','Sélectionne « Copier » dans le menu.');
  }
};
function valid(s) { return s===session && !!s.device?.gatt?.connected; }
function end(s,message) {
  if (!s || session!==s) return;
  saveKm();
  session=null;
  clearInterval(s.timer);
  clearTimeout(s.deadline);
  pending=null;
  if ($('dialog').open) $('dialog').close();
  s.device?.removeEventListener('gattserverdisconnected',s.lost);
  for (const [c,listener] of s.listeners) c.removeEventListener('characteristicvaluechanged',listener);
  try { s.device?.gatt?.disconnect(); } catch {}
  if (s.change) message+=' Réglage non vérifié, contrôle le fauteuil.';
  log(s,message);
  report={start:s.start,history:s.history,sent:s.sent,received:s.received,
    frames:s.frames,headers:s.headers,rejected:s.rejected};
  status('Hors ligne','',message);
  $('connect').disabled=false;
  $('connect').classList.remove('active');
  show('action','Connecter le fauteuil');
  render();
}
function fail(s,err) {
  if (session!==s) return;
  log(s,s.stage+' · '+(err?.name || 'Erreur'));
  end(s,'Échec pendant '+s.stage+'. Ferme l’appli Robooter et réessaie. Le diagnostic Bluetooth reste disponible.');
}
function limit(promise,ms) {
  let timer;
  return Promise.race([promise,new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(new DOMException('Délai dépassé','TimeoutError')),ms);
  })]).finally(()=>clearTimeout(timer));
}
async function discover(parent,id,service=false) {
  const method=service?'getPrimaryService':'getCharacteristic';
  try { if (parent[method]) return await parent[method](id); } catch {}
  const list=await parent[method+'s']();
  return list.find(item=>item.uuid.toLowerCase()===id);
}
function listen(s,c,fn) {
  const listener=event=>{
    if (!valid(s)) return;
    const value=event.target.value;
    if (value) fn(new Uint8Array(value.buffer,value.byteOffset,value.byteLength));
  };
  c.addEventListener('characteristicvaluechanged',listener);
  s.listeners.push([c,listener]);
}
async function standardBattery(s,gatt) {
  try {
    const service=await discover(gatt,batteryService,true);
    if (!service || !valid(s)) return;
    const c=await discover(service,batteryLevel);
    if (!c || !valid(s)) return;
    s.standard=c;
    const update=b=>{
      if (valid(s) && b.length===1 && b[0]<=100) {
        s.basic={level:b[0],time:clock()};
        render();
      }
    };
    if (c.properties?.notify || c.properties?.indicate) {
      listen(s,c,update);
      try { await c.startNotifications(); } catch {}
    }
    if (valid(s) && c.readValue && c.properties?.read!==false) {
      s.readBasic=async()=>{
        const v=await limit(c.readValue(),3500);
        update([v.getUint8(0)]);
      };
      await s.readBasic();
    }
  } catch { log(s,'Batterie standard indisponible'); }
}
async function limited(s,why) {
  clearInterval(s.timer);
  s.limited=true;
  s.stage='la lecture de la batterie standard';
  log(s,why);
  try { await limit(standardBattery(s,s.device.gatt),5500); } catch {}
  if (!valid(s)) return;
  if (!s.basic) return end(s,why+' Copie le diagnostic Bluetooth.');
  status('Accès limité','busy',why+' Seule la batterie Bluetooth standard est accessible.');
  render();
}
async function setup(s,gatt) {
  s.stage='la recherche du service Robooter';
  let tx,rx;
  for (const n of [1,4]) {
    if (!valid(s)) return;
    try {
      const service=await discover(gatt,uuid(n),true);
      if (!service) continue;
      log(s,'Service '+service.uuid);
      tx=await discover(service,uuid(2));
      rx=await discover(service,uuid(3));
      if (tx && rx) break;
    } catch (e) { log(s,'Service '+n+' · '+e.name); }
  }
  if (!valid(s)) return;
  if (!tx || !rx) {
    try {
      for (const service of await gatt.getPrimaryServices()) {
        log(s,'BLE '+service.uuid);
        for (const c of await service.getCharacteristics()) log(s,'↳ '+c.uuid);
      }
    } catch {}
    return limited(s,'Service Robooter introuvable.');
  }
  s.stage='l’activation des notifications';
  const p=tx.properties||{};
  const method=p.write && tx.writeValueWithResponse ? 'writeValueWithResponse'
      : p.writeWithoutResponse && tx.writeValueWithoutResponse ? 'writeValueWithoutResponse'
      : tx.writeValue ? 'writeValue' : tx.writeValueWithResponse ? 'writeValueWithResponse':'writeValueWithoutResponse';
  log(s,'TX 69400002 '+method+' · RX 69400003');
  s.write=data=>tx[method](data);
  const parse=decoder((...args)=>receive(s,...args),reason=>{
    s.rejected[reason]=(s.rejected[reason]||0)+1;
  });
  listen(s,rx,bytes=>{
    s.received++;
    if (s.received===1) log(s,'Première notification · '+bytes.length+' octets · début 0x'+bytes[0]?.toString(16));
    parse(bytes);
  });
  try { await rx.startNotifications(); }
  catch (e) {
    log(s,'Notifications · '+e.name);
    if (valid(s)) return limited(s,'Notifications Robooter indisponibles.');
    return;
  }
  if (!valid(s)) return;
  log(s,'Notifications activées');
  s.stage='l’ouverture de la session';
  status('Synchronisation','busy','Bluetooth connecté. En attente de la réponse Robooter…');
  s.handshake=clock();
  s.timer=setInterval(()=>tick(s),35);
  tick(s);
}
$('connect').onclick=async()=>{
  if (session) return end(session,'Fauteuil déconnecté.');
  if (!window.isSecureContext || !navigator.bluetooth?.requestDevice)
    return status('Indisponible','busy','Ouvre la page en HTTPS dans un navigateur compatible Web Bluetooth.');
  const s=session=report={start:clock(),sent:0,received:0,frames:0,headers:{},history:[],rejected:{},
    listeners:[],data:{},due:{},attempts:0,stopped:0,stage:'la sélection'};
  $('connect').disabled=true;
  show('copied','');
  status('Recherche','busy','Choisis ton E60 GT dans la liste Bluetooth.');
  render();
  try {
    const device=await navigator.bluetooth.requestDevice({acceptAllDevices:true,
      optionalServices:[uuid(1),uuid(4),batteryService,'0000180a-0000-1000-8000-00805f9b34fb']});
    if (session!==s) return;
    s.device=device;
    s.lost=()=>end(s,'Connexion Bluetooth perdue. Reconnecte le fauteuil.');
    device.addEventListener('gattserverdisconnected',s.lost);
    s.stage='la connexion Bluetooth';
    status('Connexion','busy','Connexion au fauteuil…');
    $('connect').disabled=false;
    $('connect').classList.add('active');
    show('action','Déconnecter');
    s.deadline=setTimeout(()=>end(s,'Délai dépassé pendant '+s.stage+'. Consulte le diagnostic Bluetooth.'),20000);
    const gatt=await device.gatt.connect();
    if (session!==s) { if (session?.device!==device) gatt.disconnect(); return; }
    log(s,'Lien GATT établi');
    await setup(s,gatt);
    clearTimeout(s.deadline);
  } catch (e) {
    if (s.stage==='la sélection' && ['NotFoundError','AbortError'].includes(e.name)) end(s,'Sélection annulée.');
    else fail(s,e);
  }
};
window.addEventListener('pagehide',()=>end(session,'Page fermée. Reconnecte le fauteuil.'));
document.addEventListener('visibilitychange',()=>{
  if (document.hidden && session?.device) end(session,'Page en arrière-plan. Reconnecte le fauteuil.');
});

const polls={motor:550,head:1150,battery:4000,error:9000,pack:20000,profile:20000,panel:60000,model:60000,lights:30000,options:60000,audio:30000};
function schedule(s) {
  const now=clock();
  Object.keys(s.queries).forEach((key,i)=>s.due[key]=now+i*90);
}
// RcvActionReportFaultV2 · only read the list and the requested reports.
// The list starts with a reserved four-byte field. Never retain identifiers in the log.
$('rides').onclick=()=>{
  const s=session;
  if (!s?.modern || !valid(s) || s.rides?.loading || s.change) return;
  s.rides={loading:true,rows:{},next:[0,18],deadline:clock()+4000};
  render();
};
function receiveRide(s,p) {
  const r=s.rides;
  if (!r?.loading || r.next) return;
  if (p[0]===18 && !r.ids && p.length>=2 && (p.length-2)%4===0) {
    r.ids=[];
    for (let i=6;i+3<p.length && r.ids.length<5;i+=4) r.ids.push(p.slice(i,i+4));
  } else if (p[0]===22 && r.ids && p.length>=40) {
    const label='Trajet '+(Object.keys(r.rows).length+1);
    r.rows[label]=p[31]<=100 && p[32]<=100 ? p[31]+' % → '+p[32]+' %' : 'Indisponible';
  } else return;
  if (r.ids.length) {
    r.next=[19,2,...r.ids.shift()];
    r.deadline=clock()+4000;
  } else {
    r.loading=false;
    r.message=Object.keys(r.rows).length?'':'Aucun trajet enregistré.';
  }
}
function receive(s,node,cmd,p) {
  if (!valid(s) || s.limited) return;
  const now=clock(), header=[node,cmd,p.length].join('/');
  s.frames++;
  s.headers[header]=(s.headers[header]||0)+1;
  if (cmd===0 && p.length && s.attempts) {
    const type=p[0], version=(p[1]??0)+'.'+(p[2]??0);
    if (s.queries) {
      if (s.type!==type || s.version!==version) end(s,'La version annoncée a changé. Reconnecte le fauteuil.');
      return;
    }
    log(s,'Type '+type+' · Protocole '+version+' · Nœud '+node);
    if (![8,9,10,11].includes(type) || !['0.0','1.1','1.5'].includes(version))
      return end(s,'Version Robooter non reconnue. Copie le diagnostic Bluetooth.');
    s.type=type;
    s.version=version;
    s.modern=version!=='0.0';
    s.matched=node===HEAD;
    s.queries=queries(s.modern,type);
    s.lastData=now;
    s.beat=now;
    schedule(s);
    s.stage='la lecture des données';
    return;
  }
  if (!s.queries || cmd===3) return;
  if (cmd===60 && node===HEAD) return receiveRide(s,p);
  const key=Object.keys(s.queries).find(k=>{
    const q=s.queries[k];
    return q.cmd===cmd && (q.node===node || (cmd!==4 && cmd!==59 && cmd!==13));
  });
  if (!key) return;
  const q=s.queries[key];
  if (cmd===59 && (p[0]===255 || p.length===2 && p[0]===9)) return;
  if (key==='model') p=p.slice(0,3);
  if (p.length<q.min || (key==='battery' && p[2]>100)) {
    delete s.data[key];
    if (key==='motor') s.stopped=0;
    s.rejected.valeur=(s.rejected.valeur||0)+1;
    return;
  }
  if (key==='pack' || key==='profile' || key==='switches') {
    // These controls share their opcode with the read command. Ignore echoes and acknowledgements.
    if (p[0]===255 || (s.change?.key===key && !s.change.readAt)) return;
  }
  const prev=s.data[key];
  if (key==='motor') {
    const dt=prev ? now-prev.time : Infinity;
    if (dt<1800 && node===MASTER && prev.matched && p[5]+prev.p[5]>0) {
      const km=(p[5]+prev.p[5])*dt/72000000;
      distances.total+=km;
      if (!s.resetAt || prev.time>=s.resetAt) distances.trip+=km;
      if (now-lastSave>=2000) saveKm();
    }
    if (p[5]!==0) s.stopped=0;
    else if (!s.stopped || dt>=1800) s.stopped=now;
  }
  s.data[key]={p,time:now,matched:q.node===node};
  if (['head','battery','motor'].includes(key)) s.lastData=now;
  const change=s.change;
  if (change?.key===key && change.readAt && q.node===node && change.check(p)) {
    s.change=null;
    notify('Réglage relu et confirmé par le fauteuil.');
    log(s,'Relecture confirmée · '+key);
  }
  if (pending && block(s)) cancelPending();
}
function finishChange(s,message) {
  s.change=null;
  log(s,message);
  notify(message);
  render();
}
// Only one GATT operation at a time. Heartbeats never wait for an application reply.
async function tick(s) {
  if (!valid(s) || s.writing) return;
  const now=clock();
  let packet;
  if (!s.queries) {
    if (now-s.handshake>6000) return limited(s,'Aucune réponse Robooter valide.');
    if (s.attempts>=3 || now-s.handshake<150+s.attempts*1500) return;
    s.attempts++;
    log(s,'Ouverture '+s.attempts);
    packet=frame(HEAD,0,[PERIOD & 255]);
  } else {
    if (now-s.lastData>10500) return end(s,'Mesures Robooter interrompues. Reconnecte le fauteuil et consulte le diagnostic.');
    const c=s.change;
    const rides=s.rides;
    if (rides?.loading && now>rides.deadline) {
      rides.loading=false;
      rides.message='Lecture interrompue ou historique indisponible sur ce modèle.';
    }
    if (now>=s.beat) {
      s.beat=now+PERIOD;
      packet=frame(HEAD,3,[Math.floor(Math.random()*255)]);
    } else if (c && !c.sent) {
      if (block(s) || now-c.created>1200 || c.before!==fingerprint(s,c.key) ||
          (c.cmd===59 && c.payload[0]===9 && profile(s).base!==c.modeBase))
        return finishChange(s,'État modifié. Réglage annulé.');
      c.sent=now;
      packet=frame(c.node,c.cmd,c.payload);
      log(s,'Réglage demandé · '+c.key);
    } else if (c?.sent && now-c.sent>4000) {
      return finishChange(s,'Réglage non confirmé. Vérifie le fauteuil avant de repartir.');
    } else if (!c && rides?.loading && rides.next) {
      packet=frame(HEAD,60,rides.next);
      rides.next=null;
    } else {
      let key;
      if (c?.sent && now-c.sent>300 && (!c.readAt || now-c.readAt>950)) {
        key=c.key;
        c.readAt=now;
      } else {
        key=Object.keys(s.due).filter(k=>s.due[k]<=now && k!==c?.key)
          .sort((a,b)=>s.due[a]-s.due[b])[0];
      }
      if (!key) return;
      const q=s.queries[key];
      s.due[key]=polls[key] ? now+polls[key] : Infinity;
      packet=frame(q.node,q.cmd,q.args);
    }
  }
  s.writing=true;
  try {
    await limit(s.write(packet),2500);
    s.sent++;
  } catch (e) { fail(s,e); }
  finally { s.writing=false; }
}
$('refresh').onclick=async()=>{
  if (valid(session) && session.limited && session.readBasic && !session.reading) {
    const s=session;
    s.reading=true;
    try { await s.readBasic(); }
    catch { if (valid(s)) notify('Lecture de la batterie impossible.'); }
    finally { s.reading=false; render(); }
    return;
  }
  if (!valid(session) || !session.queries || session.change) return;
  schedule(session);
  notify('Relecture demandée.');
};
function read(s,key) {
  const row=s?.data[key];
  const lifetime={motor:1800,head:3400,battery:9500,error:18000}[key]||120000;
  return row && clock()-row.time<lifetime ? row.p : null;
}
function block(s) {
  if (!s?.queries || !valid(s)) return 'Connecte le fauteuil pour lire les niveaux.';
  if (!s.modern || ![8,9].includes(s.type)) return 'Lecture seule pour cette version du fauteuil.';
  if (s.rides?.loading) return 'Lecture des trajets en cours…';
  const h=read(s,'head'),m=read(s,'motor'),b=read(s,'battery');
  if (!h || !m || !b) return 'Réglages en attente de mesures récentes du fauteuil, du moteur et de la batterie.';
  if (!s.matched || !['head','motor','battery'].every(k=>s.data[k].matched))
    return 'Lecture seule. Adresse de réponse inattendue.';
  if (!(h[0]&1)) return 'Allume le fauteuil avant de le régler.';
  if (h[1]&2 || h[2]&128) return 'Fauteuil ou Bluetooth verrouillé.';
  if (h[0]&2) return 'Freins débrayés. Réglages indisponibles.';
  if (h[1]&1) return 'Télécommande active.';
  if ((m[0]&16) || (b[1]&1)) return 'Réglages indisponibles pendant la charge.';
  if ((h[0]&16) || (h[2]&7) || (h[1]&32) || m[2] || m[3] || (m[0]&8) || (b[1]&6) || !b[2] || s.data.error?.p[0])
    return 'Vérifie les alertes et la batterie sur le fauteuil.';
  if (m[4]>4) return 'Niveau de vitesse non reconnu.';
  if (!s.stopped || clock()-s.stopped<1000 || s.data.motor.time-s.stopped<450)
    return 'Attends l’arrêt complet du fauteuil.';
  if (!$('dialog').showModal) return 'Lecture seule. Confirmation indisponible sur ce navigateur.';
  return '';
}
function fingerprint(s,key) {
  const p=read(s,key);
  if (!p || !s.data[key].matched) return '';
  return key==='motor' ? String(p[4]) : p.join(',');
}
function ask(label,key,cmd,payload,check) {
  const s=session;
  if (block(s) || s.change || pending || !fingerprint(s,key)) return;
  const q=s.queries[key];
  pending={s,key,node:q.node,cmd,payload,check,before:fingerprint(s,key),opened:clock()};
  show('change',label);
  $('dialog').showModal();
}
function cancelPending() {
  pending=null;
  if ($('dialog').open) $('dialog').close();
  render();
}
$('cancel').onclick=cancelPending;
$('dialog').oncancel=cancelPending;
$('confirm').onclick=()=>{
  const c=pending;
  cancelPending();
  if (!c || session!==c.s || block(session) || c.before!==fingerprint(session,c.key) || clock()-c.opened>30000)
    return notify('État modifié. Sélectionne à nouveau le réglage.');
  session.change={...c,created:clock()};
  render();
};
for (let i=0;i<5;i++) {
  const btn=document.createElement('button');
  btn.textContent=i+1;
  btn.setAttribute('aria-label','Niveau '+(i+1));
  btn.onclick=()=>{
    if (read(session,'motor')?.[4]===i) return;
    ask('Passer au niveau de vitesse '+(i+1)+' sur 5 ?','motor',41,[i],p=>p[4]===i);
  };
  $('gears').append(btn);
}

// DriveModeActivity.f selects one of two firmware preset banks. Never send
// the older five-command sequences which replace motor tuning parameters.
const modeNames=['Intérieur','Standard','Extérieur','Sport'];
function profile(s) {
  const key=s?.type===9?'pack':'profile';
  const info=read(s,key), panel=read(s,'panel'), model=read(s,'model');
  const current=info?.[19];
  const active=current>=1 && current<=8 ? (current-1)%4 : -1;
  const unknown={active,key,base:null};
  if (!s?.modern || !panel || !model || !info || info.length<20 ||
      !s.data.panel.matched || !s.data.model.matched || !s.data[key].matched)
    return {...unknown,hint:'En attente du modèle, de la version et du profil du fauteuil.'};
  if (panel[1]*10+(panel[2]>>1)<29)
    return {...unknown,hint:'Cette version nécessite les réglages moteur de l’application Robooter.'};
  const prefix=String.fromCharCode(...model);
  if (!/^[A-Z][A-Z0-9]{2}$/.test(prefix) || (prefix==='B05' && ![10,12].includes(info[7])))
    return {...unknown,hint:'Variante du fauteuil non identifiée.'};
  const base=prefix==='B06' || (prefix==='B05' && info[7]===12) ? 5 : 1;
  if (current!==0 && !(current>=base && current<base+4))
    return {...unknown,hint:'Profil incompatible avec le modèle annoncé. Utilise Robooter.'};
  return {key,base,active,hint:active<0?'Profil personnalisé. Choisis un mode à l’arrêt.':'Mode actuel · '+modeNames[active]};
}
modeNames.forEach((name,i)=>{
  const btn=document.createElement('button');
  btn.textContent=name;
  btn.onclick=()=>{
    const {base,key,active}=profile(session);
    if (!base || active===i || pending) return;
    const value=base+i;
    ask('Activer le mode '+name+' ? La réponse du fauteuil au joystick peut changer.',key,59,[9,value],p=>p[19]===value);
    if (pending) pending.modeBase=base;
  };
  $('modes').append(btn);
});
function renderModes(s,disabled) {
  const {active,base,hint}=profile(s);
  Array.from($('modes').children).forEach((btn,i)=>{
    btn.disabled=disabled || !base || i===active;
    btn.setAttribute('aria-pressed',String(i===active));
  });
  show('modeHint',hint);
}
const fields=[];
const choices=labels=>Object.fromEntries(labels.map((label,i)=>[i,label]));
const binary=choices(['Désactivé','Activé']);
function field(group,title,key,options,get,build) {
  const label=document.createElement('label'), text=document.createElement('span');
  label.className='field';
  text.textContent=title;
  const input=document.createElement(options?'select':'input');
  if (options) {
    input.add(new Option('Indisponible',''));
    input.options[0].disabled=true;
    for (const [value,name] of Object.entries(options)) input.add(new Option(name,value));
  } else input.type='color';
  label.append(text,input);
  $(group).append(label);
  const current=s=>{
    const p=read(s,key);
    if (!p) return '';
    const v=get(p);
    if (v==null || (options && !Object.hasOwn(options,v))) return '';
    return String(v);
  };
  input.onchange=()=>{
    const s=session, prior=current(s), value=input.value;
    input.value=prior;
    if (!prior || value===prior || block(s) || s.change || (options && !Object.hasOwn(options,value))) return;
    const [cmd,payload,check]=build(options?Number(value):value,read(s,key));
    const warning=key==='audio' && payload[1]===0 && read(s,key)[1]===1
      ? ' Tu risques de ne plus entendre les avertissements du fauteuil.' : '';
    ask(title+' · '+(options?options[value]:value)+' ?'+warning,key,cmd,payload,check);
  };
  fields.push((s,disabled)=>{
    const value=current(s);
    input.disabled=disabled || !value || !fingerprint(s,key);
    if (options) {
      if (input.value!==value) input.value=value;
    } else {
      label.hidden=!value;
      if (value && document.activeElement!==input && input.value!==value) input.value=value;
    }
  });
}
const plain=(cmd,index=0)=>v=>[cmd,[v],p=>p[index]===v];
field('lightControls','Groupe de LED','lights',{1:'Allumées',2:'Éteintes'},p=>p[0],plain(48));
const colorful=p=>(read(session,'options')?.[0]&4) && p[1]<=2;
const rgb=p=>'#'+p.slice(2,5).map(n=>n.toString(16).padStart(2,'0')).join('');
function colorChange(data) {
  return [105,data,p=>data.every((v,i)=>v===p[i+1])];
}
field('lightControls','Effet lumineux','lights',choices(['Fixe','Défilement','Pulsation']),
  p=>colorful(p)?p[1]:null,(v,p)=>colorChange([v,...p.slice(2,5)]));
field('lightControls','Couleur','lights',null,p=>colorful(p)?rgb(p):null,
  (v,p)=>colorChange([p[1],...v.slice(1).match(/../g).map(x=>parseInt(x,16))]));
const power=p=>Math.max(...p.slice(2,5));
const levels=Object.fromEntries(Array.from({length:10},(_,i)=>[(i+1)*10,(i+1)*10+' %']));
field('lightControls','Intensité des LED couleur','lights',levels,
  p=>colorful(p) && power(p)?Math.max(1,Math.round(power(p)/25.5))*10:null,
  (v,p)=>colorChange([p[1],...p.slice(2,5).map(x=>Math.round(x/power(p)*255*v/100))]));
field('lightControls','Voyant de batterie','pack',{0:'0 %',25:'25 %',50:'50 %',75:'75 %',100:'100 %'},
  p=>p[1],v=>[59,[0,v],p=>p[1]===v]);
function audioValid(p) { return p[0]<=1 && p[1]<=1 && [80,90,100].includes(p[2]); }
function audioField(title,index,values) {
  field('soundControls',title,'audio',values,p=>audioValid(p)?p[index]:null,(v,p)=>{
    const data=p.slice(0,3);
    data[index]=v;
    return [106,data,result=>data.every((n,i)=>n===result[i])];
  });
}
audioField('Annonces vocales',0,binary);
audioField('Volume commun',2,{80:'Bas',90:'Moyen',100:'Fort'});
audioField('Alertes sonores',1,binary);
field('soundControls','Langue du fauteuil','language',
  choices(['Anglais','Français','Italien','Espagnol','Coréen','Japonais','Allemand','Portugais','Russe','Chinois']),
  p=>p[0],plain(107));
field('prefs','Mise en veille','standby',choices(['Jamais','10 min','20 min','30 min','40 min','50 min','60 min']),
  p=>p[0],plain(108));
field('prefs','Mémoriser le niveau de vitesse','switches',binary,p=>(p[0]>>1)&1,
  v=>[58,[1,v],p=>((p[0]>>1)&1)===v]);

function list(id,rows) {
  const el=$(id);
  const data=JSON.stringify(rows);
  if (el.dataset.rows===data) return;
  el.dataset.rows=data;
  el.replaceChildren();
  for (const [label,value] of Object.entries(rows)) {
    const dt=document.createElement('dt'), dd=document.createElement('dd');
    dt.textContent=label;
    dd.textContent=value??'—';
    el.append(dt,dd);
  }
}
function version(p) {
  return p ? p[1]+'.'+(p[2]>>1)+'.'+(p[7]??0)+' · matériel '+p[3]+'.'+p[4] : null;
}
function render() {
  const s=session;
  const h=read(s,'head'),m=read(s,'motor'),b=read(s,'battery'),pack=read(s,'pack');
  const basic=s?.basic && clock()-s.basic.time<60000 ? s.basic.level : null;
  const fault=b && (b[1]&6);
  const level=fault ? null : b?.[2]??basic;
  const gear=m && m[4]<5?m[4]:null;
  const reason=block(s);
  const disabled=!!reason || !!s?.change;
  const state=(p,i,mask,on='Oui',off='Non')=>p ? (p[i]&mask?on:off) : null;
  if (s?.queries) {
    if (h && m && b) status('En ligne','live','Mesures reçues du fauteuil. Garde cette page au premier plan.');
    else if (h || m || b) status('Accès partiel','busy','Certaines mesures manquent. Utilise « Relire les données » ou consulte le diagnostic.');
    else status('Lecture','busy','Session ouverte. En attente des mesures…');
  }
  $('refresh').disabled=s?.limited ? !s.readBasic || !!s.reading : !s?.queries || !!s.change;
  $('rides').disabled=!s?.modern || !h || !!s.change || !!s.rides?.loading;
  show('rideState',s?.rides?.loading?'Lecture en cours…':s?.rides?.message || '');
  list('rideList',s?.rides?.rows || {});
  show('soc',String(level??'—'));
  $('meter').style.width=(level??0)+'%';
  show('charge',fault?'Erreur batterie':level==null?'En attente':!b?'Bluetooth standard':
    b[1]&1 || (m?.[0]&16)?'En charge':(m?.[0]&8)?'Tension faible':level===100?'Pleine':'Sur batterie');
  show('full',maxKm?format(maxKm)+' km':'— km');
  show('left',maxKm && level!=null?'≈ '+format(maxKm*level/100)+' km':'— km');
  if (maxKm) show('estimate','Estimation proportionnelle à la charge. Le terrain, la température et l’état de la batterie peuvent réduire la distance réelle.');
  show('speed',m?format(m[5]/10):'—');
  show('trip','≈ '+format(distances.trip,2)+' km');
  show('total','≈ '+format(distances.base+distances.total,2)+' km');
  show('distanceNote',savedLocally?'Suivi local sur ce navigateur pour un fauteuil. '+(distances.base?'Kilométrage antérieur inclus.':'Ajoute tes kilomètres antérieurs pour compléter le cumul.'):'Stockage indisponible. Ces distances seront perdues en fermant la page.');
  renderModes(s,disabled);
  show('gearText','Niveau '+(gear==null?'—':gear+1+' / 5'));
  show('guard',s?.change?'Vérification du réglage sur le fauteuil…':reason || 'Sélectionne un niveau puis confirme à l’arrêt.');
  Array.from($('gears').children).forEach((btn,i)=>{
    btn.disabled=disabled || gear===i;
    btn.setAttribute('aria-pressed',String(gear===i));
  });
  fields.forEach(update=>update(s,disabled));
  const code=m?m[2]+256*m[3]:null;
  list('status',{
    'Alimentation':state(h,0,1,'Allumé','Éteint'),
    'Verrouillage':state(h,1,2,'Verrouillé','Déverrouillé'),
    'Freins débrayés':state(h,0,2),
    'Télécommande active':state(h,1,1),
    'Vitesse limitée':state(h,1,16),
    'Mode descente':state(h,1,64),
    'Régulateur':state(h,1,128,'Activé','Désactivé'),
    'Alertes sonores':state(h,1,8,'Activées','Désactivées'),
    'Code moteur':code==null?null:'0x'+code.toString(16).padStart(4,'0').toUpperCase(),
    'Code fauteuil':read(s,'error')?.[0]
  });
  const d=read(s,'drive');
  const index=d?[70,75,80,85,90,95].indexOf(d[0]):-1;
  list('drive',{
    'Limite de vitesse':index>=0?'Niveau '+(index+1)+' / 6':null,
    'Assistance':d?.[1]===80?'Normal':d?.[1]===85?'Renforcé':state(h,3,64,'Renforcé','Normal'),
    'Accélération':d?.[3], 'Décélération':d?.[4], 'Vitesse en virage':d?.[5],
    'Correction de direction':d?.[2], 'Mode de correction':d?.[6]
  });
  list('versions',{
    'Protocole':s?.version,
    'Commande':version(read(s,'panel')),
    'Contrôleur':version(read(s,'controller')),
    'Capacité configurée':pack?.[15] && pack[15]<100 ? pack[15]+' Ah':null,
    'LED multicolores':state(read(s,'options'),0,4),
    'Allumage à distance':state(read(s,'switches'),0,4,'Autorisé','Désactivé')
  });
  diagnostic();
}
setInterval(()=>{
  if (!session) return;
  if (pending && (block(session) || clock()-pending.opened>30000)) cancelPending();
  render();
},400);
render();
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js',{updateViaCache:'none'}).catch(()=>{});
}

