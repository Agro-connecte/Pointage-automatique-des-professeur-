const express=require('express'),crypto=require('crypto'),fs=require('fs'),{Pool}=require('pg');
const E=process.env,TZ=E.TZ_ECOLE||'Africa/Dakar';
for(const k of['DATABASE_URL','SECRET','SCHOOL_LAT','SCHOOL_LNG'])if(!E[k])throw new Error('Variable manquante : '+k);
const db=new Pool({connectionString:E.DATABASE_URL,ssl:E.PGSSL==='off'?false:{rejectUnauthorized:false}});
const q=async(s,p)=>(await db.query(s,p)).rows;
const app=express();app.use(express.json());
const hash=(pin,sel=crypto.randomBytes(16).toString('hex'))=>sel+':'+crypto.scryptSync(pin,sel,32).toString('hex');
const sign=d=>crypto.createHmac('sha256',E.SECRET).update(d).digest('hex');
const fail=(m,c=400)=>{const e=new Error(m);e.code_http=c;throw e};
const route=(m,path,roles,fn)=>app[m](path,async(req,res)=>{try{
 let u;if(roles){const[id,exp,s]=(req.headers.authorization||'').split('.');
  if(s!==sign(id+'.'+exp)||Date.now()>+exp)fail('Reconnectez-vous',401);
  [u]=await q('select * from users where id=$1 and actif',[id]);
  if(!u||!roles.includes(u.role))fail('Accès refusé',403)}
 res.json(await fn(req,u)||{ok:true});
}catch(e){if(!e.code_http)console.error(e);res.status(e.code_http||500).json({erreur:e.code_http?e.message:'Erreur du serveur'})}});
const ALL=['directeur','surveillant','professeur'],DIR=['directeur'];

route('post','/api/login',null,async({body})=>{
 const[u]=await q('select * from users where tel=$1 and actif',[String(body.tel||'').replace(/\s/g,'')]);
 if(!u)fail('Numéro ou code incorrect',401);
 if(u.bloque_jusqu>new Date())fail('Compte bloqué 15 minutes',429);
 const[sel]=u.pin.split(':');
 if(hash(String(body.pin),sel)!==u.pin){
  await q("update users set echecs=case when echecs>=4 then 0 else echecs+1 end, bloque_jusqu=case when echecs>=4 then now()+interval '15 minutes' end where id=$1",[u.id]);
  fail('Numéro ou code incorrect',401)}
 await q('update users set echecs=0 where id=$1',[u.id]);
 const d=u.id+'.'+(Date.now()+12*36e5);
 return{token:d+'.'+sign(d),nom:u.nom,role:u.role}});

function surPlace({lat,lng,precision}){
 if(![lat,lng,precision].every(Number.isFinite))fail('Position GPS requise');
 const r=Math.PI/180,a=Math.sin((lat-E.SCHOOL_LAT)*r/2)**2+Math.cos(lat*r)*Math.cos(E.SCHOOL_LAT*r)*Math.sin((lng-E.SCHOOL_LNG)*r/2)**2;
 const m=12742000*Math.asin(Math.sqrt(a));
 if(precision>200)fail('Position trop imprécise, activez le GPS et réessayez');
 if(m>(+E.RADIUS_M||150))fail("Vous n'êtes pas dans l'établissement")}
route('post','/api/pointer',['professeur'],async({body},u)=>{
 surPlace(body);
 const[o]=await q("select id,debut<now()-interval '12 hours' as vieux from pointages where user_id=$1 and fin is null",[u.id]);
 if(body.action!==(o?'sortie':'arrivee'))fail('Actualisez la page puis réessayez',409);
 if(!o){await q('insert into pointages(user_id,taux) values($1,$2)',[u.id,u.taux]);return{message:'Arrivée enregistrée'}}
 if(o.vieux)fail('Départ oublié : demandez au directeur de le corriger');
 await q('update pointages set fin=now() where id=$1',[o.id]);return{message:'Départ enregistré'}});

const MOIS="to_char(p.debut at time zone $1,'YYYY-MM')";
const moisCourant=async()=>(await q("select to_char(now() at time zone $1,'YYYY-MM') m",[TZ]))[0].m;
route('get','/api/mois',ALL,async({query},u)=>{
 const mois=query.mois||await moisCourant(),p=[TZ,mois],moi=u.role==='professeur';if(moi)p.push(u.id);
 let lignes=await q(`select p.id,u.id uid,u.nom,p.debut,p.fin,p.taux from pointages p join users u on u.id=p.user_id where ${MOIS}=$2 ${moi?'and u.id=$3':''} order by p.debut desc`,p);
 const totaux={};
 for(const l of lignes){const t=totaux[l.uid]||={nom:l.nom,heures:0,montant:0};
  if(l.fin){const h=(l.fin-l.debut)/36e5;t.heures+=h;t.montant+=h*l.taux}}
 const voitArgent=u.role!=='surveillant';
 if(!voitArgent)lignes=lignes.map(({taux,...l})=>l);
 return{mois,lignes,totaux:voitArgent?Object.values(totaux).map(t=>({...t,heures:+t.heures.toFixed(2),montant:Math.round(t.montant)})):[]}});

route('get','/api/moi',['professeur'],async(req,u)=>{
 const[ouvert]=await q('select id,debut from pointages where user_id=$1 and fin is null',[u.id]);
 const[s]=await q("select coalesce(sum(extract(epoch from fin-debut))/3600,0) h from pointages where user_id=$1 and debut>=date_trunc('week',now() at time zone $2) at time zone $2",[u.id,TZ]);
 return{ouvert:ouvert||null,semaine:+Number(s.h).toFixed(2)}});
route('post','/api/signaler',['professeur'],async({body},u)=>{
 const fin=new Date(body.fin);if(isNaN(fin)||fin>new Date())fail('Heure de sortie invalide');
 const r=await q("insert into signalements(pointage_id,fin) select id,$2 from pointages where id=$1 and user_id=$3 and fin is null and $2>debut and $2<=debut+interval '12 hours' on conflict(pointage_id) do update set fin=excluded.fin returning pointage_id",[body.id,fin,u.id]);
 if(!r.length)fail("La sortie doit suivre l'arrivée de 12 h maximum");
 return{message:'Oubli signalé, en attente de validation'}});
route('get','/api/signalements',DIR,()=>q('select p.id,u.nom,p.debut,s.fin from signalements s join pointages p on p.id=s.pointage_id join users u on u.id=p.user_id where p.fin is null order by p.debut'));
route('post','/api/decider',DIR,async({body})=>{
 if(body.valider)await q('update pointages p set fin=s.fin from signalements s where s.pointage_id=p.id and p.id=$1 and p.fin is null',[body.id]);
 await q('delete from signalements where pointage_id=$1',[body.id])});

route('get','/api/comptes',DIR,()=>q('select id,nom,tel,role,taux,actif from users order by nom'));
route('post','/api/comptes',DIR,async({body:b})=>{
 if(!b.nom||!b.tel||!/^\d{6}$/.test(b.pin)||!['professeur','surveillant'].includes(b.role)||!(+b.taux>=0))fail('Vérifiez le nom, le téléphone, le code à 6 chiffres et le taux');
 const r=await q('insert into users(nom,tel,role,pin,taux) values($1,$2,$3,$4,$5) on conflict(tel) do update set nom=$1,pin=$4,taux=$5,actif=true,echecs=0,bloque_jusqu=null where users.role=$3 returning id',[b.nom,b.tel.replace(/\s/g,''),b.role,hash(b.pin),Math.round(+b.taux)]);
 if(!r.length)fail('Ce numéro est déjà utilisé par un autre type de compte')});
route('post','/api/desactiver',DIR,async({body})=>{await q("update users set actif=false where id=$1 and role<>'directeur'",[body.id])});
route('post','/api/corriger',DIR,async({body})=>{
 const fin=new Date(body.fin);if(isNaN(fin)||fin>new Date())fail('Heure de départ invalide');
 const r=await q("update pointages set fin=$2 where id=$1 and $2>debut and $2<=debut+interval '12 hours' and not exists(select 1 from clotures where mois=to_char(debut at time zone $3,'YYYY-MM')) returning id",[body.id,fin,TZ]);
 if(!r.length)fail("Impossible : mois clôturé, ou départ hors des 12 h après l'arrivée");
 await q('delete from signalements where pointage_id=$1',[body.id])});

async function envoyer(tel,texte){
 if(!E.TWILIO_SID)return false;
 const from=E.TWILIO_FROM,to=from.startsWith('whatsapp:')?'whatsapp:'+tel:tel;
 const r=await fetch(`https://api.twilio.com/2010-04-01/Accounts/${E.TWILIO_SID}/Messages.json`,{method:'POST',
  headers:{Authorization:'Basic '+Buffer.from(E.TWILIO_SID+':'+E.TWILIO_TOKEN).toString('base64')},
  body:new URLSearchParams({From:from,To:to,Body:texte})});
 if(!r.ok)console.error('Envoi refusé',await r.text());
 return r.ok}
async function cloturer(mois){
 if(!/^\d{4}-\d{2}$/.test(mois)||mois>=await moisCourant())fail('Seul un mois terminé peut être clôturé');
 const ouverts=await q(`select 1 from pointages p where ${MOIS}=$2 and fin is null`,[TZ,mois]);
 if(ouverts.length)fail('Corrigez d’abord les départs oubliés de '+mois);
 await q(`insert into bilans(mois,user_id,heures,montant) select $2,user_id,round(sum(extract(epoch from fin-debut)/3600)::numeric,2),round(sum(extract(epoch from fin-debut)/3600*taux)) from pointages p where ${MOIS}=$2 group by user_id on conflict do nothing`,[TZ,mois]);
 await q('insert into clotures(mois) values($1) on conflict do nothing',[mois]);
 const reste=await q('select b.*,u.nom,u.tel from bilans b join users u on u.id=b.user_id where mois=$1 and not envoye',[mois]);
 let n=0;for(const b of reste){
  if(await envoyer(b.tel,`Bonjour ${b.nom}, bilan ${mois} : ${b.heures} h, ${b.montant} FCFA.`)){
   await q('update bilans set envoye=true where mois=$1 and user_id=$2',[mois,b.user_id]);n++}}
 return{message:`${mois} clôturé, ${n} message(s) envoyé(s) sur ${reste.length}`}}
const precedent=async()=>{const[a,m]=(await moisCourant()).split('-');return new Date(Date.UTC(+a,m-2,1)).toISOString().slice(0,7)};
route('post','/api/cloturer',DIR,async()=>cloturer(await precedent()));
route('post','/cron/cloture',null,async req=>{
 if(!E.CRON_SECRET||req.headers['x-cron-secret']!==E.CRON_SECRET)fail('Accès refusé',403);
 return cloturer(await precedent())});
app.get('/',(req,res)=>res.sendFile(__dirname+'/'+['index.html','index (5).html'].find(f=>require('fs').existsSync(__dirname+'/'+f))));

(async()=>{
 await db.query(`create table if not exists users(
 id serial primary key, nom text not null, tel text unique not null,
 role text not null check(role in('directeur','surveillant','professeur')),
 pin text not null, taux int not null default 0, actif boolean not null default true,
 echecs int not null default 0, bloque_jusqu timestamptz);
create table if not exists pointages(
 id serial primary key, user_id int not null references users(id),
 debut timestamptz not null default now(), fin timestamptz, taux int not null);
create unique index if not exists un_seul_ouvert on pointages(user_id) where fin is null;
create table if not exists bilans(
 mois text not null, user_id int not null references users(id),
 heures numeric not null, montant int not null, envoye boolean not null default false,
 primary key(mois,user_id));
create table if not exists clotures(mois text primary key, le timestamptz default now());
create table if not exists signalements(pointage_id int primary key references pointages(id), fin timestamptz not null);
alter table signalements enable row level security;
alter table users enable row level security;
alter table pointages enable row level security;
alter table bilans enable row level security;
alter table clotures enable row level security;`);
 const[d]=await q("select 1 from users where role='directeur'");
 if(!d){if(!/^\d{6}$/.test(E.ADMIN_PIN)||!E.ADMIN_TEL)throw new Error('Définissez ADMIN_TEL et ADMIN_PIN (6 chiffres)');
  await q("insert into users(nom,tel,role,pin) values('Directeur',$1,'directeur',$2)",[E.ADMIN_TEL,hash(E.ADMIN_PIN)])}
 app.listen(E.PORT||3000,()=>console.log('Pointage prêt'));
})().catch(e=>{console.error(e);process.exit(1)});
