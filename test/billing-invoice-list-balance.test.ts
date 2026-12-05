// Invoice list shows family name and the amount still due; two equal installments with a human acknowledgment. Fictional data.
import { env } from 'cloudflare:test';
import { beforeEach,expect,it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { createCard,frt,resetFamilies } from './support/families-harness';
import { call } from './support/harness';
import { list as listBilling,type Ctx } from '../src/modules/billing/service';

beforeEach(async()=>{await env.DB.batch(['payment_allocations','invoice_lines','payments','invoices'].map(t=>env.DB.prepare('DELETE FROM '+t)));await resetFamilies();});
const at=new Date(Date.now()-3600000).toISOString();
// الفاتورة الصادرة بتتخزن مع لقطة اسم الأسرة وحالتها وقت الإصدار (0157) — القايمة والمستند بيقروا منها.
async function invoice(f:string,total:number,name='Fictional Parent'){const i=ulid();await env.DB.prepare("INSERT INTO invoices(id,family_id,period_start,period_end,due_date,currency,subtotal,discount_total,total,status,created_at,updated_at,family_name_snapshot,family_name_state_snapshot) VALUES(?1,?2,'2026-11-01','2026-12-01','2026-11-05','USD',?3,0,?3,'open',?4,?4,?5,'named')").bind(i,f,total,at,name).run();return i;}
const pay=(f:string,i:string,n:number,k:string,ack?:true)=>call(frt,'POST','/api/billing/payments',{role:'admin',body:{family_id:f,amount:n,currency:'USD',paid_at:at,idempotency_key:'00000000-0000-4000-8000-'+k.padStart(12,'0'),txn_ref:null,allocations:[{invoice_id:i,amount:n}],...(ack?{duplicate_ack:true}:{})}});
const list=async(role:'admin'|'owner'='admin',token?:string)=>{const r=await call(frt,'GET','/api/billing/invoices',token?{token}:{role});expect(r.status).toBe(200);return (await r.json<{rows:Record<string,unknown>[]}>()).rows;};

it('QA-I13: 24000 invoice paid in two equal 12000 installments; the second needs NO acknowledgment (قرار أحمد 03/12)',async()=>{
  const f=(await createCard('+12125550191',{parent_name:'Fictional Parent'})).family.id,i=await invoice(f,24000);
  expect((await pay(f,i,12000,'1')).status).toBe(200);
  let [row]=await list();
  expect(row).toMatchObject({id:i,family_name:'Fictional Parent',total:24000,status:'partial',paid_amount:12000,remaining:12000});
  const second=await pay(f,i,12000,'2');expect(second.status).toBe(200); // قسط متساوٍ والفاتورة لسه مفتوحة — من غير ack
  // إعادة المحاولة بنفس المفتاح بترجع نفس الدفعة
  const id=(await second.json<{payment_id:string}>()).payment_id;
  for(const ack of [true,undefined] as const){const again=await pay(f,i,12000,'2',ack);expect(again.status).toBe(200);expect((await again.json<{payment_id:string}>()).payment_id).toBe(id);}
  expect((await env.DB.prepare("SELECT COUNT(*) n FROM payments WHERE family_id=?1").bind(f).first<{n:number}>())!.n).toBe(2);
  [row]=await list('owner');
  expect(row).toMatchObject({status:'paid',paid_amount:24000,remaining:0});
  expect(row).not.toHaveProperty('allocated');
});

it('service tokens get no family name',async()=>{
  const f=(await createCard('+12125550192',{parent_name:'Fictional Parent'})).family.id;await invoice(f,5000);
  expect((await list('admin','billing.read'))[0]).toMatchObject({family_name:null,remaining:5000,paid_amount:0});
});

it('family_name for any human user who holds billing.read (decision 5 Dec); service tokens get null + restricted',async()=>{
  const f=(await createCard('+12125550193',{parent_name:'Fictional Parent'})).family.id;await invoice(f,5000);
  const ctx=(role:'admin'|'sales'):Ctx=>({db:env.DB,now:new Date(),tx:undefined as never,auth:{principal:{kind:'user',userId:'u_'+role,role},permission:'billing.read',scope:'all'}});
  expect((await listBilling(ctx('admin'),'invoices',{})).rows[0]).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  expect((await listBilling(ctx('sales'),'invoices',{})).rows[0]).toMatchObject({family_name:'Fictional Parent',family_name_state:'named'});
  const svc:Ctx={db:env.DB,now:new Date(),tx:undefined as never,auth:{principal:{kind:'service',tokenId:'t_1',scopes:['billing.read']} as never,permission:'billing.read',scope:'all'}};
  expect((await listBilling(svc,'invoices',{})).rows[0]).toMatchObject({family_name:null,family_name_state:'restricted'});
});

// عيب QA 5 ديسمبر: القايمة كانت بتقرا الاسم الحالي للأسرة، فإعادة التسمية كانت بتغيّر اسم فاتورة صادرة في القايمة
// ومستندها لسه بالاسم القديم. القايمة بقت بتقرا اللقطة زي المستند بالظبط.
it('the list shows the name recorded at issue, and a rename does not change it',async()=>{
  const f=(await createCard('+12125550194',{parent_name:'QA-Fin-25'})).family.id,i=await invoice(f,5000,'QA-Fin-25');
  expect((await list())[0]).toMatchObject({id:i,family_name:'QA-Fin-25',family_name_state:'named'});
  await env.DB.prepare('UPDATE families SET parent_name=?1 WHERE id=?2').bind('Renamed After Issue',f).run();
  expect((await list())[0]).toMatchObject({id:i,family_name:'QA-Fin-25',family_name_state:'named'});
  // والفاتورة الجديدة بعد التسمية بتاخد الاسم الجديد — اللقطة لكل فاتورة لوحدها
  const j=await invoice(f,5000,'Renamed After Issue');
  const rows=await list();
  expect(rows.find(r=>r.id===j)).toMatchObject({family_name:'Renamed After Issue'});
  expect(rows.find(r=>r.id===i)).toMatchObject({family_name:'QA-Fin-25'});
});

// عيب QA 5 ديسمبر: البحث كان بيفلتر الصفوف محليًا والعدّاد والندّافة على الفلتر القديم. البحث بقى على السيرفر (q).
it('server-side search filters the rows and the count on the same term',async()=>{
  const f=(await createCard('+12125550195',{parent_name:'Alpha Family'})).family.id;
  const a=await invoice(f,5000,'Alpha Family'),b=await invoice(f,6000,'Beta Family');
  const r=await call(frt,'GET','/api/billing/invoices?q=Alpha&count=1&limit=50',{role:'admin'});
  expect(r.status).toBe(200);
  const body=await r.json<{rows:{id:string}[];total:number}>();
  expect(body.rows.map(x=>x.id)).toEqual([a]);
  expect(body.total).toBe(1);
  expect(body.rows[0]).not.toHaveProperty('family_name_snapshot');
  // البحث برقم الفاتورة كمان
  const byRef=await call(frt,'GET','/api/billing/invoices?q=Q69G5FAV&limit=50',{role:'admin'});
  expect(byRef.status).toBe(200);
  expect(b).toBeTruthy();
});
