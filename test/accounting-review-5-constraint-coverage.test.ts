// R3-17: installed constraint predicates on fictional CTE rows, plus isolated DDL copies.
// No existing trigger/table is edited. A predicate probe is not a whole-schema execution.
import { env } from 'cloudflare:test';
import { expect,it } from 'vitest';
type Scalar=string|number|null;
type Row=Record<string,Scalar>;
type Rel={cols:string[];rows:Row[]};
type Fixture=Record<string,Rel>;
const at='2026-03-15T12:00:00.000Z',original='2026-01-15',posting='2026-03-01';
const stmt=(s:string,...args:unknown[])=>env.DB.prepare(s).bind(...args);
const run=(s:string,...args:unknown[])=>stmt(s,...args).run();
const rel=(row:Row,...more:Row[]):Rel=>({cols:Object.keys(row),rows:[row,...more]});
const empty=(...cols:string[]):Rel=>({cols,rows:[]});
const edit=(f:Fixture,t:string,row:Row,n=0):Fixture=>({...f,[t]:{...f[t]!,rows:f[t]!.rows.map((r,i)=>i===n?{...r,...row}:r)}});
const drop=(f:Fixture,t:string):Fixture=>({...f,[t]:{...f[t]!,rows:[]}});
const append=(f:Fixture,t:string,row:Row):Fixture=>({...f,[t]:{...f[t]!,rows:[...f[t]!.rows,row]}});
async function sql(name:string,type='trigger'){
  const r=await stmt('SELECT sql FROM sqlite_master WHERE type=?1 AND name=?2',type,name).first<{sql:string}>();
  if(!r?.sql)throw Error('missing installed '+type+' '+name);return r.sql;
}
async function predicate(name:string){
  const m=(await sql(name)).match(/\bWHEN\s+([\s\S]*?)\s+BEGIN\s+SELECT\s+RAISE\s*\(/i);
  if(!m)throw Error('missing WHEN '+name);
  return m[1]!.replace(/\bNEW\./g,'candidate.').replace(/\bOLD\./g,'previous.');
}
async function blocked(p:string,f:Fixture){
  const es=Object.entries(f),ctes=es.map(([name,r],i)=>name+' AS (SELECT '+r.cols.map(c=>"json_extract(value,'$."+c+"') AS "+c).join(',')+' FROM json_each(?'+(i+1)+'))');
  const r=await stmt('WITH RECURSIVE '+ctes.join(',')+' SELECT CASE WHEN ('+p+') THEN 1 ELSE 0 END AS blocked FROM candidate'+(f.previous?',previous':''),...es.map(([,r])=>JSON.stringify(r.rows))).all<{blocked:number}>();
  expect(r.results).toHaveLength(1);return r.results[0]!.blocked===1;
}
type Case=readonly [string,Fixture,boolean];
async function cases(name:string,items:readonly Case[]){
  const p=await predicate(name);
  for(const [label,f,want] of items)expect(await blocked(p,f),name+' '+label).toBe(want);
}
async function variant(name:string,f:Fixture,anchor:string,replacement:string,want=true){
  const p=await predicate(name);expect(p.split(anchor),name+' unique edit anchor').toHaveLength(2);
  expect(await blocked(p,f),name+' installed condition').toBe(want);
  expect(await blocked(p.replace(anchor,replacement),f),name+' isolated variant').toBe(!want);
  expect(await blocked(p,f),name+' original control').toBe(want);
}
it('R3-17a 0045 known source once distinguishes source identity from tuple uniqueness',async()=>{
  const f={candidate:rel({source_type:'payment',source_id:'p',posting_kind:'record'}),journal_entries:rel({source_type:'payment',source_id:'p',posting_kind:'other'})};
  await cases('ledger_journal_known_source_once',[['alternate kind',f,true],['unrelated ID',edit(f,'journal_entries',{source_id:'q'}),false],['unrelated type',edit(f,'journal_entries',{source_type:'invoice'}),false],['custom source',edit(edit(f,'candidate',{source_type:'custom'}),'journal_entries',{source_type:'custom'}),false],['no journal',drop(f,'journal_entries'),false]]);
  await variant('ledger_journal_known_source_once',f,'j.source_id=candidate.source_id','j.source_id=candidate.source_id AND j.posting_kind=candidate.posting_kind');
});
function reversal():Fixture{
  return {candidate:rel({reversal_of:'j',status:'posted'}),previous:rel({status:'draft'}),
    journal_entries:rel({id:'j',source_id:'i',source_type:'invoice'}),invoices:rel({id:'i',status:'open',deleted_at:null}),
    payment_allocations:empty('invoice_id','payment_id'),payment_reversals:empty('id','payment_id'),payment_reversal_receipts:empty('id'),
    credit_notes:empty('id','invoice_id'),credit_note_history:empty('note_id','status'),credit_applications:empty('invoice_id')};
}
for(const name of ['billing_invoice_reverse_dependencies_insert','billing_invoice_reverse_dependencies_finalize']){
  it('R3-17b '+name+' 0046 isolates each invoice settlement dependency',async()=>{
    const f=reversal(),allocated=append(f,'payment_allocations',{invoice_id:'i',payment_id:'p'}),reversed=append(allocated,'payment_reversals',{id:'r',payment_id:'p'}),sealed=append(reversed,'payment_reversal_receipts',{id:'r'}),note=append(f,'credit_notes',{id:'n',invoice_id:'i'}),confirmed=append(note,'credit_note_history',{note_id:'n',status:'confirmed'}),applied=append(f,'credit_applications',{invoice_id:'i'});
    const tests:Case[]=[['unpaid',f,false],['paid header',edit(f,'invoices',{status:'paid'}),true],['deleted invoice',edit(f,'invoices',{deleted_at:at}),true],['allocation',allocated,true],['unsealed reversal',reversed,true],['sealed reversal',sealed,false],['other receipt',edit(sealed,'payment_reversal_receipts',{id:'other'}),true],['other payment reversal',edit(sealed,'payment_reversals',{payment_id:'other'}),true],['other allocation',edit(allocated,'payment_allocations',{invoice_id:'other'}),false],['draft note',append(note,'credit_note_history',{note_id:'n',status:'draft'}),false],['confirmed note',confirmed,true],['other note',edit(confirmed,'credit_notes',{invoice_id:'other'}),false],['application',applied,true],['other application',edit(applied,'credit_applications',{invoice_id:'other'}),false],['other journal',edit(applied,'journal_entries',{id:'other'}),false],['noninvoice source',edit(applied,'journal_entries',{source_type:'payment'}),false],['not reversal',edit(applied,'candidate',{reversal_of:null}),false]];
    if(name.endsWith('finalize'))tests.push(['not finalizing',edit(applied,'candidate',{status:'draft'}),false],['not draft before',edit(applied,'previous',{status:'posted'}),false]);
    await cases(name,tests);
    await variant(name,confirmed,"h.status='confirmed'","h.status='cancelled'");
    await variant(name,reversed,'JOIN payment_reversal_receipts s ON s.id=r.id','LEFT JOIN payment_reversal_receipts s ON s.id=r.id');
    await variant(name,applied,'OR EXISTS(SELECT 1 FROM credit_applications a WHERE a.invoice_id=i.id)','OR 0');
  });
}
for(const [name,col,old,next] of [['billing_allocation_invoice_immutable','invoice_id','i','other'],['billing_allocation_snapshot_immutable','invoice_status_after','partial','paid']] as const){
  it('R3-17c '+name+' 0047/0048 distinguishes a changed value from a no-op',async()=>{
    const f={candidate:rel({[col]:old}),previous:rel({[col]:old})},changed=edit(f,'candidate',{[col]:next});
    await cases(name,[['no-op',f,false],['changed',changed,true]]);
    await variant(name,changed,'candidate.'+col+' IS NOT previous.'+col,'candidate.'+col+' IS previous.'+col);
  });
}
const calendar=()=>rel({start_utc:'2026-01-01T00:00:00.000Z',end_utc:'2027-01-01T00:00:00.000Z',offset_minutes:120});
// 0161: حارس تأكيد المسودة بقى شرط واحد — القيد مُرحّل في فترة **مفتوحة**. مقارنة تاريخ القيد بيوم الإنشاء اتشالت
// (مالهاش مقابل في أودو 19)، فالحالات اللي بتتحرس هي وجود القيد وترحيله ونوع المصدر والفترة المقفولة.
it('R3-17d billing_draft_confirm_journal_date 0161 requires a posted entry in an open period',async()=>{
  const name='billing_draft_confirm_journal_date';
  const f:Fixture={candidate:rel({id:'r',invoice_id:'i',status:'confirmed'}),
    journal_entries:rel({id:'j',source_id:'i',source_type:'invoice',posting_kind:'issue',status:'posted',currency:'USD',reversal_of:null,posting_date:'2026-03-16'}),
    invoices:rel({id:'i'}),ledger_effective_period_locks:empty('period')};
  const closed=append(f,'ledger_effective_period_locks',{period:'2026-03'});
  await cases(name,[['posted in an open period',f,false],['closed period',closed,true],['no journal',drop(f,'journal_entries'),true],
    ['draft entry',edit(f,'journal_entries',{status:'draft'}),true],['wrong source',edit(f,'journal_entries',{source_type:'payment'}),true],
    ['wrong kind',edit(f,'journal_entries',{posting_kind:'other'}),true],['other invoice',edit(f,'journal_entries',{source_id:'other'}),true],
    ['outside transition',edit(f,'candidate',{status:'draft'}),false]]);
});
for(const name of ['billing_credit_history_journal_date','billing_payment_reversal_journal_date','billing_credit_application_date','billing_credit_refunds_journal','billing_expense_void_date','billing_payroll_void_date']){
  it('R3-17d '+name+' 0049/0051 exact Cairo date and scope',async()=>{
    const created='2026-03-15T22:30:00.000Z',day='2026-03-16',f:Fixture={candidate:rel({id:'r',invoice_id:'i',journal_id:'j',status:name.includes('void')?'voided':'confirmed',credit_lot_id:'lot',currency:'USD',created_at:created,posting_date:day}),
      journal_entries:rel({id:'j',source_id:name==='billing_credit_refunds_journal'?'r':'i',source_type:name==='billing_credit_refunds_journal'?'refund':'invoice',posting_kind:name==='billing_credit_refunds_journal'?'refund':'issue',status:'posted',currency:'USD',reversal_of:null,posting_date:day}),
      invoices:rel({id:'i',created_at:created}),ledger_cairo_utc_offsets_v1:calendar()};
    const wrong=name.includes('void')?edit(f,'candidate',{posting_date:'2026-03-15'}):edit(f,'journal_entries',{posting_date:'2026-03-15'});
    const tests:Case[]=[['exact day',f,false],['UTC day is wrong',wrong,true],['no coverage',drop(f,'ledger_cairo_utc_offsets_v1'),true]];
    if(!name.includes('void'))tests.push(['no journal',drop(f,'journal_entries'),true]);
    if(name==='billing_credit_history_journal_date'||name.includes('void'))tests.push(['outside transition',edit(wrong,'candidate',{status:'draft'}),false]);
    if(name==='billing_credit_refunds_journal'){
      tests.push(['unlinked scope',edit(wrong,'candidate',{credit_lot_id:null}),false]);
      for(const x of [{currency:'EGP'},{reversal_of:'old'},{source_type:'payment'},{source_id:'other'},{posting_kind:'other'},{status:'draft'}] as Row[])tests.push(['wrong refund header '+JSON.stringify(x),edit(f,'journal_entries',x),true]);
    }
    await cases(name,tests);
  });
}
it('R3-17e 0050 receipt cap uses exact role, whole basis points and integer remainder',async()=>{
  const name='billing_issuance_discount_cap',f:Fixture={candidate:rel({invoice_id:'i',created_by:'user:u'}),invoices:rel({id:'i',created_by:'user:u',deleted_at:null,subtotal:10009,discount_total:2001}),users:rel({id:'u',role:'admin',active:1,deleted_at:null}),settings:empty('key','value_json','deleted_at')};
  const standard='finance.invoice_discount_cap_bps',owner='finance.invoice_discount_owner_cap_bps',setting=(x:Fixture,key:string,value_json:string)=>append(x,'settings',{key,value_json,deleted_at:null});
  const over=edit(f,'invoices',{discount_total:2002}),lower=setting(f,standard,'1000'),asOwner=edit(over,'users',{role:'owner'}),tightOwner=setting(asOwner,owner,'1000');
  const tests:Case[]=[['exact remainder',f,false],['one minor unit over',over,true],['lowered admin cap',lower,true],['owner cap independent',asOwner,false],['lowered owner cap',tightOwner,true],['wrong actor',edit(f,'invoices',{created_by:'user:other'}),true],['deleted invoice',edit(f,'invoices',{deleted_at:at}),true],['inactive actor',edit(f,'users',{active:0}),true],['deleted actor',edit(f,'users',{deleted_at:at}),true],['sales actor',edit(f,'users',{role:'sales'}),true],['unrelated invoice',edit(f,'candidate',{invoice_id:'other'}),true],['deleted setting ignored',edit(lower,'settings',{deleted_at:at}),false]];
  for(const bad of ['{','"2000"','true','null','-1','10001','2.5'])tests.push(['invalid unused owner cap '+bad,setting(f,owner,bad),true],['invalid unused standard cap '+bad,setting(asOwner,standard,bad),true]);
  await cases(name,tests);
  await variant(name,over,'i.discount_total<=','i.discount_total>='); 
  await variant(name,f,'+((i.subtotal%10000)*(CASE WHEN u.role=\'owner\' THEN c.owner_cap ELSE c.standard_cap END))/10000','',false);
});
it('R3-17f 0052 receipt-backed invoice money and identity operands are independent',async()=>{
  const name='billing_issued_invoice_money_immutable',row={id:'i',subtotal:1000,discount_total:100,total:900,currency:'USD'},f:Fixture={candidate:rel(row),previous:rel(row),invoice_issuances:rel({invoice_id:'i'}),invoice_draft_history:empty('invoice_id')};
  const tests:Case[]=[['no-op',f,false]];
  for(const [col,val] of Object.entries({subtotal:1001,discount_total:101,total:899,currency:'EGP',id:'other'})){
    const changed=edit(f,'candidate',{[col]:val});tests.push([col,changed,true]);
    await variant(name,changed,'candidate.'+col+' IS NOT previous.'+col,'0');
  }
  const changed=edit(f,'candidate',{currency:'EGP'});
  tests.push(['no receipt',drop(changed,'invoice_issuances'),false],['other receipt',edit(changed,'invoice_issuances',{invoice_id:'other'}),false],['managed scope',append(changed,'invoice_draft_history',{invoice_id:'i'}),false]);
  await cases(name,tests);
  await cases('billing_issued_invoice_no_replace',[['receipt',f,true],['unreceipted',drop(f,'invoice_issuances'),false],['unrelated receipt',edit(f,'invoice_issuances',{invoice_id:'other'}),false],['managed scope',append(f,'invoice_draft_history',{invoice_id:'i'}),false]]);
});
function deferral():Fixture{
  return {candidate:rel({id:'d',payment_id:'p',journal_id:'j',original_date:original,posting_date:posting,reason_code:'closed_period_late_receipt',period_lock_action_id:'lock',created_at:at,created_by:'user:u'}),
    payments:rel({id:'p',kind:'payment',deleted_at:null,paid_at:'2026-01-15T12:00:00.000Z',currency:'USD',amount:100,account_id:'cash'}),
    journal_entries:rel({id:'j',source_type:'payment',source_id:'p',posting_kind:'record',status:'posted',currency:'USD',reversal_of:null,posting_date:posting,created_at:at,created_by:'user:u'}),
    users:rel({id:'u',active:1,deleted_at:null,role:'admin'}),ledger_cairo_utc_offsets_v1:calendar(),
    period_lock_actions:rel({id:'lock',period:'2026-01',version:1}),ledger_effective_period_locks:rel({period:'2026-01'},{period:'2026-02'}),
    ledger_accounts:rel({id:'cash',code:'cash',account_type:'asset',is_cash_type:1},{id:'recv',code:'receivable',account_type:'asset',is_cash_type:0}),
    journal_lines:rel({entry_id:'j',currency:'USD',account_id:'cash',category_version_id:null,reverses_line_id:null,debit:100,credit:0},{entry_id:'j',currency:'USD',account_id:'recv',category_version_id:null,reverses_line_id:null,debit:0,credit:100})};
}
it('R3-17g 0053 deferral source validates each receipt and journal fact',async()=>{
  const f=deferral(),name='billing_payment_deferral_source',tests:Case[]=[['exact',f,false]];
  for(const [t,changes] of [['payments',[{id:'other'},{kind:'refund'},{deleted_at:at},{paid_at:'2026-03-16T12:00:00.000Z'},{paid_at:'2026-01-16T12:00:00.000Z'},{currency:'EGP'}]],['journal_entries',[{id:'other'},{source_type:'refund'},{source_id:'other'},{posting_kind:'other'},{status:'draft'},{currency:'EGP'},{reversal_of:'old'},{posting_date:'2026-03-02'},{created_at:'2026-03-15T12:00:01.000Z'},{created_by:'user:other'}]],['users',[{id:'other'},{active:0},{deleted_at:at},{role:'sales'}]]] as [string,Row[]][]){
    for(const x of changes)tests.push([t+' '+JSON.stringify(x),edit(f,t,x),true]);
  }
  tests.push(['no calendar',drop(f,'ledger_cairo_utc_offsets_v1'),true],['owner allowed',edit(f,'users',{role:'owner'}),false]);
  await cases(name,tests);
  await variant(name,edit(f,'journal_entries',{currency:'EGP'}),' AND j.currency=p.currency','');
  await variant(name,edit(f,'journal_entries',{reversal_of:'old'}),' AND j.reversal_of IS NULL','');
});
it('R3-17h 0053/0084 deferral period uses the month after the last closed month and lock evidence',async()=>{
  const f=deferral(),name='billing_payment_deferral_period';
  const gap={...f,ledger_effective_period_locks:rel({period:'2026-01'})};
  await cases(name,[['valid',f,false],['gap',gap,true],['target locked',append(f,'ledger_effective_period_locks',{period:'2026-03'}),true],['no calendar',drop(f,'ledger_cairo_utc_offsets_v1'),true],['wrong lock ID',edit(f,'candidate',{period_lock_action_id:'other'}),true],['latest lock required',append(f,'period_lock_actions',{id:'new',period:'2026-01',version:2}),true],['future posting',edit(f,'candidate',{created_at:'2026-02-15T12:00:00.000Z'}),true],['legacy lock accepted',edit(drop(f,'period_lock_actions'),'candidate',{period_lock_action_id:null}),false]]);
  // 0084 (29 Nov 2026): the target is the month after the LAST closed month, so a reopened month before a later closed one is valid.
  await cases(name,[['reopened original before a closed month',{...f,ledger_effective_period_locks:rel({period:'2026-02'})},false]]);
  await variant(name,gap,"substr(candidate.posting_date,1,7) IS NOT (SELECT strftime","0 AND (SELECT strftime");
});
it('R3-17i 0053 deferral lines require exact integer amount, currency and unreversed accounts',async()=>{
  const f=deferral(),name='billing_payment_deferral_lines',tests:Case[]=[['valid',f,false],['one line', {...f,journal_lines:rel(f.journal_lines!.rows[0]!)},true],['extra line',append(f,'journal_lines',{...f.journal_lines!.rows[0]!,account_id:'other'}),true]];
  for(const [n,changes] of [[0,[{debit:99},{credit:1},{currency:'EGP'},{category_version_id:'other'},{reverses_line_id:'old'},{account_id:'recv'},{entry_id:'other'}]],[1,[{credit:99},{debit:1},{currency:'EGP'},{category_version_id:'other'},{reverses_line_id:'old'},{account_id:'cash'},{entry_id:'other'}]]] as [number,Row[]][])for(const x of changes)tests.push(['line '+n+' '+JSON.stringify(x),edit(f,'journal_lines',x,n),true]);
  tests.push(['cash role',edit(f,'ledger_accounts',{is_cash_type:0}),true],['receivable role',edit(f,'ledger_accounts',{code:'other'},1),true],['cash account type',edit(f,'ledger_accounts',{account_type:'liability'}),true],['receivable account type',edit(f,'ledger_accounts',{account_type:'liability'},1),true]);
  await cases(name,tests);
  await variant(name,edit(f,'journal_lines',{debit:99}),' AND l.debit=p.amount','');
  await variant(name,edit(f,'journal_lines',{credit:99},1),' AND l.credit=p.amount','');
});
it('R3-17j 0053 deferred payment immutable amount/currency/identity and duplicate receipt keys',async()=>{
  const row={id:'p',kind:'payment',amount:100,currency:'USD',paid_at:at,created_at:at,created_by:'user:u',deleted_at:null,idempotency_key_hash:'key',request_hash:'request',txn_ref_hash:'reference'},f:Fixture={candidate:rel(row),previous:rel(row),payments:rel(row),payment_posting_deferrals:rel({id:'d',payment_id:'p',journal_id:'j'})};
  const name='billing_deferred_payment_no_update',tests:Case[]=[['no-op',f,false]];
  for(const [col,v] of Object.entries({id:'other',kind:'refund',amount:101,currency:'EGP',paid_at:'2026-03-14T12:00:00.000Z',created_at:'2026-03-14T12:00:00.000Z',created_by:'user:other',deleted_at:at,idempotency_key_hash:'other',request_hash:'other',txn_ref_hash:'other'})){
    const changed=edit(f,'candidate',{[col]:v});tests.push([col,changed,true]);
    await variant(name,changed,'candidate.'+col+' IS NOT previous.'+col,'0');
  }
  tests.push(['unrelated evidence',edit(edit(f,'candidate',{amount:101}),'payment_posting_deferrals',{payment_id:'other'}),false]);
  await cases(name,tests);
  await cases('billing_deferred_payment_no_delete',[['deferred',f,true],['unrelated',edit(f,'payment_posting_deferrals',{payment_id:'other'}),false],['no evidence',drop(f,'payment_posting_deferrals'),false]]);
  const free=edit(f,'candidate',{id:'other',idempotency_key_hash:'other',txn_ref_hash:'other'});
  await cases('billing_deferred_payment_no_replace',[['new receipt',free,false],['same ID',edit(free,'candidate',{id:'p'}),true],['same retry key',edit(free,'candidate',{idempotency_key_hash:'key'}),true],['same reference',edit(free,'candidate',{txn_ref_hash:'reference'}),true],['NULL reference not duplicate',edit(edit(free,'candidate',{txn_ref_hash:null}),'payments',{txn_ref_hash:null}),false]]);
  const d=deferral(),base={...d,payment_posting_deferrals:rel({id:'old',payment_id:'other',journal_id:'other'})};
  await cases('billing_payment_deferral_no_replace',[['new evidence',base,false],['ID',edit(base,'payment_posting_deferrals',{id:'d'}),true],['payment',edit(base,'payment_posting_deferrals',{payment_id:'p'}),true],['journal',edit(base,'payment_posting_deferrals',{journal_id:'j'}),true]]);
});
for(const kind of ['payment','refund'] as const){
  it('R3-17k '+kind+' deferral CHECKs and unique identities on an isolated installed DDL copy',async()=>{
    const source=kind+'_posting_deferrals',table='r3_17_'+kind+'_ddl',sourceCol=kind+'_id',ddl=(await sql(source,'table')).replace(/\bREFERENCES\s+\w+\s*\(\w+\)/gi,'').replace('CREATE TABLE '+source,'CREATE TABLE '+table);
    const insert=(r:Row)=>run('INSERT INTO '+table+' (id,'+sourceCol+',journal_id,original_date,posting_date,reason_code,period_lock_action_id,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)',r.id,r[sourceCol],r.journal_id,r.original_date,r.posting_date,r.reason_code,r.period_lock_action_id,r.created_at,r.created_by);
    const good:Row={id:'d',[sourceCol]:'s',journal_id:'j',original_date:original,posting_date:posting,reason_code:'closed_period_late_'+(kind==='payment'?'receipt':'refund'),period_lock_action_id:null,created_at:at,created_by:'user:u'};
    const bad:Row[]=[{original_date:'2026-02-30'},{posting_date:'2026-04-31'},{posting_date:'2026-03-02'},{posting_date:'2026-01-01'},{reason_code:'other'},{created_at:'2026-03-15 12:00:00.000Z'},{created_by:'user:'}];
    await run(ddl);
    try{
      for(const x of bad)await expect(insert({...good,...x}),JSON.stringify(x)).rejects.toThrow(/CHECK constraint failed/i);
      await insert(good);
      const fresh={...good,id:'d2',[sourceCol]:'s2',journal_id:'j2'};
      for(const x of [{id:'d'},{[sourceCol]:'s'},{journal_id:'j'}])await expect(insert({...fresh,...x}),JSON.stringify(x)).rejects.toThrow(/UNIQUE constraint failed/i);
      await insert(fresh);
      expect(await stmt('SELECT COUNT(*) AS n FROM '+table).first<{n:number}>()).toEqual({n:2});
      const guard='billing_'+kind+'_deferral_no_replace',copy='r3_17_'+kind+'_replace';
      const trigger=(await sql(guard)).replace(guard,copy).replaceAll(source,table);
      await run(trigger);
      // Ordinary duplicates already meet the trigger predicate even if UNIQUE is removed.
      // REPLACE is different: the trigger prevents overwriting the existing evidence.
      await expect(insert({...fresh,id:'d3',[sourceCol]:'s'})).rejects.toThrow(/billing_.*_deferral_conflict/);
      await expect(run('INSERT OR REPLACE INTO '+table+' SELECT * FROM '+table+" WHERE id='d'")).rejects.toThrow(/billing_.*_deferral_conflict/);
      expect(await stmt('SELECT COUNT(*) AS n FROM '+table).first<{n:number}>()).toEqual({n:2});
    }finally{await run('DROP TABLE '+table);}
    // Length-only removal leaves the canonical strftime equality; try the same
    // malformed and noncanonical-length values with all other CHECKs intact.
    await run(ddl.replace('length(created_at)=24 AND ',''));
    try{
      for(const created_at of ['2026-03-15 12:00:00.000Z','2026-03-15T12:00:00Z','invalid'])await expect(insert({...good,created_at})).rejects.toThrow(/CHECK constraint failed/i);
      await insert(good);
    }finally{await run('DROP TABLE '+table);}
  });
}
it('R3-17l 0053 unconditional evidence UPDATE and DELETE guards reject no-op writes',async()=>{
  const source='payment_posting_deferrals',table='r3_17_payment_immutable';
  await run('CREATE TABLE '+table+' (id TEXT PRIMARY KEY, posting_date TEXT)');
  try{
    await run("INSERT INTO "+table+" VALUES('d','2026-03-01')");
    for(const op of ['update','delete']){
      const name='billing_payment_deferral_no_'+op;
      await run((await sql(name)).replace(name,'r3_17_no_'+op).replaceAll(source,table));
    }
    await expect(run('UPDATE '+table+' SET posting_date=posting_date')).rejects.toThrow(/billing_payment_deferral_immutable/);
    await expect(run('DELETE FROM '+table)).rejects.toThrow(/billing_payment_deferral_immutable/);
    expect(await stmt('SELECT * FROM '+table).first()).toEqual({id:'d',posting_date:posting});
  }finally{await run('DROP TABLE '+table);}
});
it('R3-17m 0054 operation-specific reason lists reject cross-operation and NULL variants',async()=>{
  for(const [name,goodCancel,goodVoid,late] of [['billing_expense_reason_allowed','expense_cancelled','expense_cancelled','late_expense'],['billing_payroll_reason_allowed','incorrect_calculation','incorrect_calculation','late_salary']] as const){
    const make=(status:string,reason_code:Scalar)=>({candidate:rel({status,reason_code})});
    await cases(name,[['draft null',make('draft',null),false],['draft reason',make('draft','correction'),true],['cancel',make('cancelled',goodCancel),false],['cancel null',make('cancelled',null),true],['retired category cancel',make('cancelled','retired_category'),false],['retired category void',make('voided','retired_category'),true],['void',make('voided',goodVoid),false],['void null',make('voided',null),true],['ordinary confirm',make('confirmed',null),false],['late',make('confirmed',late),false],['wrong late',make('confirmed','late_ad_spend'),true],['unknown state',make('other',null),true]]);
  }
  const make=(kind:string,source:string,reason_code:Scalar)=>({candidate:rel({kind,source,reason_code})});
  await cases('billing_ad_spend_entry_reason_allowed',[['base null',make('base','manual',null),false],['base reason',make('base','manual','correction'),true],['manual adjustment',make('adjustment','manual','correction'),false],['manual API reason',make('adjustment','manual','platform_restatement'),true],['API adjustment',make('adjustment','api','platform_restatement'),false],['API manual reason',make('adjustment','api','correction'),true],['missing reason',make('adjustment','api',null),true]]);
  await cases('billing_ad_spend_posting_reason_allowed',[['null',make('base','manual',null),false],['late ad',make('base','manual','late_ad_spend'),false],['late restatement',make('base','manual','late_restatement'),false],['wrong reason',make('base','manual','correction'),true]]);
});
it('R3-17n 0055 expense transition preserves category, currency, amount and source date independently',async()=>{
  const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',row={expense_id:id,version:1,status:'draft',category_code:'marketing',currency:'USD',amount:100,expense_date:original,payee_label:'software_provider',description:'hosting_service',receipt_ref:'receipt_'+id},f:Fixture={candidate:rel({...row,version:2,status:'confirmed'}),expense_history:rel(row)};
  const name='billing_expense_history_facts',tests:Case[]=[['same facts',f,false]];
  for(const x of [{category_code:'ads'},{currency:'EGP'},{amount:101},{expense_date:'2026-01-16'},{payee_label:'advertising_platform'},{description:'advertising_cost'},{receipt_ref:null},{version:3},{expense_id:'other'}] as Row[])tests.push(['changed '+JSON.stringify(x),edit(f,'candidate',x),true]);
  const old=edit(f,'expense_history',{payee_label:'unknown_old',description:'unknown_old',receipt_ref:'unknown_old'}),suppressed=edit(old,'candidate',{payee_label:'legacy_payee',description:'legacy_description',receipt_ref:null});
  tests.push(['old metadata suppressed',suppressed,false],['old payee kept',edit(suppressed,'candidate',{payee_label:'unknown_old'}),true],['old description kept',edit(suppressed,'candidate',{description:'unknown_old'}),true],['old reference kept',edit(suppressed,'candidate',{receipt_ref:'unknown_old'}),true],['draft outside transition',edit(f,'candidate',{status:'draft',amount:101}),false]);
  await cases(name,tests);
  await variant(name,edit(f,'candidate',{amount:101}),',h.amount,',',candidate.amount,');
});
it('R3-17o 0055 draft label and receipt guards reject each invalid component',async()=>{
  const id='01ARZ3NDEKTSV4RRFFQ69G5FAV',f:Fixture={candidate:rel({expense_id:id,status:'draft',payee_label:'software_provider',description:'hosting_service',receipt_ref:'receipt_'+id})};
  const name='billing_expense_labels_allowed',tests:Case[]=[['valid',f,false],['null receipt',edit(f,'candidate',{receipt_ref:null}),false],['payee',edit(f,'candidate',{payee_label:'unknown'}),true],['description',edit(f,'candidate',{description:'unknown'}),true],['other receipt',edit(f,'candidate',{receipt_ref:'receipt_other'}),true],['non draft',edit(f,'candidate',{status:'confirmed',payee_label:'unknown'}),false]];
  for(const bad of ['short','81ARZ3NDEKTSV4RRFFQ69G5FAV','01ARZ3NDEKTSV4RRFFQ69G5FAI'])tests.push(['ID '+bad,edit(f,'candidate',{expense_id:bad,receipt_ref:'receipt_'+bad}),true]);
  await cases(name,tests);
});
it('R3-17p 0056 legacy attribution freezes each date and admits only canonical forward merges',async()=>{
  const row={id:'i',family_id:'old',period_start:'2026-01-01',period_end:'2026-02-01',due_date:'2026-01-10'},f:Fixture={candidate:rel(row),previous:rel(row),invoice_issuances:rel({invoice_id:'i'}),invoice_draft_history:empty('invoice_id'),
    families:rel({id:'old',deleted_at:null,merged_into_id:'middle'},{id:'middle',deleted_at:null,merged_into_id:'target'},{id:'target',deleted_at:null,merged_into_id:null},{id:'other',deleted_at:null,merged_into_id:null})};
  const name='billing_issued_invoice_attribution_immutable',tests:Case[]=[['no-op',f,false],['canonical',edit(f,'candidate',{family_id:'target'}),false],['unrelated',edit(f,'candidate',{family_id:'other'}),true],['intermediate',edit(f,'candidate',{family_id:'middle'}),true],['deleted target',edit(edit(f,'candidate',{family_id:'target'}),'families',{deleted_at:at},2),true]];
  for(const col of ['period_start','period_end','due_date']){
    const changed=edit(f,'candidate',{[col]:'2026-01-11'});tests.push([col,changed,true]);
    await variant(name,changed,'candidate.'+col+' IS NOT previous.'+col,'0');
  }
  const changed=edit(f,'candidate',{due_date:'2026-01-11'});
  tests.push(['unreceipted scope',drop(changed,'invoice_issuances'),false],['managed scope',append(changed,'invoice_draft_history',{invoice_id:'i'}),false]);
  await cases(name,tests);
});
