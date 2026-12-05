// R3-16: real stored-value variants; only fictional settings rows, no production or financial writes.
import { env } from 'cloudflare:test';
import { expect,it } from 'vitest';
import { ulid } from '../src/shared/ulid';
import { readOverdueSettings,planOverdueMarkers } from '../src/modules/billing/overdue-planner';
import { readReviewMarkerSettings,planReviewMarkers,type ReviewItem } from '../src/modules/billing/review-markers';
import { discountPolicy,normalizeDraft,DISCOUNT_CAP_KEY,OWNER_DISCOUNT_CAP_KEY } from '../src/modules/billing/invoice-drafts';
import { ctx,admin,owner } from './support/accounting-review-2';
const at='2026-01-15T12:00:00.000Z',H=3600000,D=24*H,clock=(age:number)=>new Date(Date.parse(at)+age);
async function withSetting(key:string,raw:string,probe:(set:(raw:string)=>Promise<unknown>)=>Promise<void>){
  const id=ulid(),db=env.DB;
  // No deletion of any existing row: an unexpected pre-existing setting fails the fixture insert.
  await db.prepare('INSERT INTO settings(id,key,value_json,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)').bind(id,key,raw,at).run();
  try{await probe(raw=>db.prepare('UPDATE settings SET value_json=?2 WHERE id=?1').bind(id,raw).run());}
  finally{await db.prepare('DELETE FROM settings WHERE id=?1').bind(id).run();}
}
it('R3-16a stored overdue grace changes the exact Cairo marker boundary',async()=>{
  const key='finance.overdue_grace_days',items=[{id:'fictional_invoice',due_date:'2026-01-15',status:'open',recorded_markers:[] as const}],due='2026-01-17T22:00:00.000Z',now=new Date(due);
  await withSetting(key,'2',async set=>{
    const s=await readOverdueSettings(env.DB);expect(s[key]).toBe(2);
    expect(planOverdueMarkers(items,new Date(now.getTime()-1),s)).toEqual({markers:[],skipped:[]});
    expect(planOverdueMarkers(items,now,s)).toEqual({markers:[{item_id:'fictional_invoice',marker:'overdue',due_at:due,reason_code:'invoice_overdue_due'}],skipped:[]});
    await set('2.5');const fallback=await readOverdueSettings(env.DB);expect(fallback[key]).toBe(7);
    expect(planOverdueMarkers(items,now,fallback)).toEqual({markers:[],skipped:[]});
    expect(planOverdueMarkers(items,now,{[key]:2.5})).toEqual({markers:[],skipped:[{reason_code:'invalid_settings'}]});
  });
});
const review:ReviewItem={id:'fictional_request',created_at:at,status:'pending',recorded_markers:[]};
const variants=[
  ['R3-16b','payment.request_reminder_hours',48,24,2*D,'reminder',72],
  ['R3-16c','payment.request_escalation_days',4,3,4*D,'escalation',7],
  ['R3-16d','payment.request_late_review_days',9,7,9*D,'late',3],
] as const;
for(const [name,key,changed,baseline,age,marker,badOrder] of variants){
  it(name+' stored '+key+' controls its independent UTC threshold',async()=>{
    await withSetting(key,String(changed),async set=>{
      const s=await readReviewMarkerSettings(env.DB);expect(s[key]).toBe(changed);
      const before=planReviewMarkers([review],clock(age-1),s);
      expect(before.skipped).toEqual([]);expect(before.markers.some(m=>m.marker===marker)).toBe(false);
      expect(planReviewMarkers([review],clock(age),s)).toEqual({markers:[{item_id:review.id,marker,due_at:clock(age).toISOString(),reason_code:'review_'+marker+'_due'}],skipped:[]});
      await set('1.5');const fallback=await readReviewMarkerSettings(env.DB);expect(fallback[key]).toBe(baseline);
      expect(planReviewMarkers([review],clock(age),{...s,[key]:1.5})).toEqual({markers:[],skipped:[{reason_code:'invalid_settings'}]});
      await set(String(badOrder));const inverted=await readReviewMarkerSettings(env.DB);expect(inverted[key]).toBe(badOrder);
      expect(planReviewMarkers([review],clock(10*D),inverted)).toEqual({markers:[],skipped:[{reason_code:'invalid_settings'}]});
    });
  });
}
for(const [name,key,principal,cap,discount] of [['R3-16e',DISCOUNT_CAP_KEY,admin,1500,150],['R3-16f',OWNER_DISCOUNT_CAP_KEY,owner,3500,350]] as const){
  it(name+' changed '+key+' enforces exact integer money boundary and invalid settings',async()=>{
    const zero={mode:'amount',value:0},line={subscription_id:ulid(),currency:'USD',amount:1000,discount:zero};
    const body={family_id:ulid(),period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-15',currency:'USD',discount:{mode:'amount',value:discount},lines:[line]};
    const policy=()=>{if(principal.kind!=='user')throw Error('expected fictional human principal');return discountPolicy(ctx(principal),[principal.userId,principal.role]);};
    await withSetting(key,String(cap),async set=>{
      const p=await policy();expect(p.cap_bps).toBe(cap);
      const v=normalizeDraft(body,p.cap_bps);expect(v).toMatchObject({subtotal:1000,discount_total:discount,total:1000-discount,cap_bps:cap});
      expect(v.lines[0]?.invoice_discount).toBe(discount);
      for(const amount of [v.subtotal,v.discount_total,v.total,v.lines[0]?.invoice_discount]){expect(Number.isSafeInteger(amount)).toBe(true);expect(Object.is(amount,-0)).toBe(false);}
      expect(()=>normalizeDraft({...body,discount:{mode:'amount',value:discount+1}},p.cap_bps)).toThrow('invoice discount cap exceeded');
      for(const bad of [-0,1.5,Number.MAX_SAFE_INTEGER+1]){
        expect(()=>normalizeDraft({...body,discount:{mode:'amount',value:bad}},p.cap_bps)).toThrow('invalid invoice minor amount');
        expect(()=>normalizeDraft({...body,lines:[{...line,amount:bad}]},p.cap_bps)).toThrow('invalid invoice minor amount');
      }
      for(const bad of ['{','"1500"','1.5','-1','10001']){await set(bad);await expect(policy()).rejects.toMatchObject({code:'conflict',message:'invalid invoice discount cap'});}
    });
  });
}

// QA 5 ديسمبر (C3/V4): تاريخ استحقاق قبل بداية الفترة كان بيعدي المعاينة والحفظ.
it('C3/V4: استحقاق قبل بداية الفترة بيترفض على السيرفر', () => {
  const body = { family_id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', period_start: '2026-12-01', period_end: '2027-01-01', due_date: '2026-11-15', currency: 'USD', discount: { mode: 'amount', value: 0 }, lines: [{ subscription_id: '01ARZ3NDEKTSV4RRFFQ69G5FAW', currency: 'USD', amount: 1000, discount: { mode: 'amount', value: 0 } }] };
  expect(() => normalizeDraft(body, 2000)).toThrow('invoice due date precedes the period start');
  expect(normalizeDraft({ ...body, due_date: '2026-12-01' }, 2000)).toMatchObject({ due_date: '2026-12-01' });
});
