// M8 gateway fee, M9 opening balance, M10 internal transfer: fixed-shape journals built here, never free-form input.
// Each posts through postJournal (period locks, balance and account rules apply). Totals stay in integer minor units per currency.
import { CURRENCIES,type Currency } from '../../contracts/types';
import { ledgerSourceOff } from '../../shared/reason-text';
import { cairoToday } from '../../shared/time';
import { ulid } from '../../shared/ulid';
import { invalid,conflict,isId } from './validation';
import type { Ctx } from './service';
import { fields,date,ledgerAuth,guardActor,ledgerConflict,paymentIdFrom } from './ledger-common';
import { postJournal,stageJournal } from './ledger-posting';

export const OPENING_DATE='2026-12-01';
const cur=(v:unknown):Currency=>CURRENCIES.includes(v as Currency)?v as Currency:invalid('explicit supported currency required');
const amt=(v:unknown):number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0?v:invalid('positive integer minor units required');
interface Acct{id:string;account_type:string;active:number;is_cash_type:number;code:string}
async function cashAccount(ctx:Ctx,id:unknown,what:string):Promise<Acct>{
  if(typeof id!=='string'||!id)return invalid(what+' account required');
  const a=await ctx.db.prepare('SELECT id,code,account_type,active,is_cash_type FROM ledger_accounts WHERE id=?1').bind(id).first<Acct>();
  if(!a||a.active!==1||a.account_type!=='asset'||a.is_cash_type!==1)return conflict(what+' account must be an active cash, bank or gateway account');
  return a;
}
// أسماء عربية لمصادر اليومية: الرسالة مالهاش أي معرّف إنجليزي ظاهر للموظف (قاعدة أحمد في رسائل الخطأ).
const SOURCE_LABEL:Record<string,string>={fx_conversion:'تحويل عملة',opening_balance:'رصيد افتتاحي',account_transfer:'تحويل بين حسابين',gateway_fee:'رسوم البوابة',owner_drawings:'سحب المالك',owner_contributions:'إيداع المالك'};
async function requireSource(ctx:Ctx,code:string){
  if(!await ctx.db.prepare('SELECT 1 FROM financial_source_types WHERE code=?1 AND active=1').bind(code).first())return conflict(ledgerSourceOff(SOURCE_LABEL[code]??'اليومية'),'ledger_source_switched_off');
}
const line=(account_id:string,currency:Currency,debit:number,credit:number,category_version_id:string|null=null)=>({account_id,category_version_id,currency,debit,credit,reverses_line_id:null});

/** M9: owner only. The opening balance of an account is the net of its opening journals (all dated 2026-12-01).
 * Setting a new amount posts only the difference as one more opening journal; earlier journals are never edited. */
const OPENING_NET=`SELECT COALESCE(SUM(l.debit-l.credit),0) AS net FROM journal_entries e JOIN journal_lines l ON l.entry_id=e.id
  WHERE e.source_type='opening_balance' AND e.status='posted' AND e.currency=?2 AND l.account_id=?1`;
export async function setOpeningBalance(ctx:Ctx,input:unknown){
  const args=await ledgerAuth(ctx,true);await requireSource(ctx,'opening_balance');
  const v=fields(input,['account_id','currency','amount']),a=await cashAccount(ctx,v.account_id,'opening'),c=cur(v.currency);
  const amount=typeof v.amount==='number'&&Number.isSafeInteger(v.amount)&&v.amount>=0?v.amount:invalid('nonnegative integer minor units required');
  const net=(await ctx.db.prepare(OPENING_NET).bind(a.id,c).first<{net:number}>())!.net,delta=amount-net;
  if(delta===0)return {journal_id:null,changed:false,amount};
  guardActor(ctx,args);
  ctx.tx.assert('SELECT 1 WHERE ('+OPENING_NET.replace('AS net','')+')=?3',[a.id,c,net]);
  const up=delta>0,m=Math.abs(delta);
  const r=await stageJournal(ctx,{source_type:'opening_balance',source_id:ulid(),posting_kind:'opening',posting_date:OPENING_DATE,currency:c,reversal_of:null,
    lines:[line(a.id,c,up?m:0,up?0:m),line('la_opening_equity',c,up?0:m,up?m:0)]});
  try{await ctx.tx.commit();}catch(e){if(ledgerConflict(e))return conflict('opening balance changed meanwhile; reload and retry');throw e;}
  return {journal_id:r.journal_id,changed:true,amount};
}
/** Read: current opening balances (net of opening journals) per account and currency. */
export async function listOpeningBalances(ctx:Ctx){
  await ledgerAuth(ctx,true);
  const rows=(await ctx.db.prepare(`SELECT l.account_id,e.currency,SUM(l.debit-l.credit) AS amount FROM journal_entries e JOIN journal_lines l ON l.entry_id=e.id
    WHERE e.source_type='opening_balance' AND e.status='posted' AND l.account_id<>'la_opening_equity' GROUP BY l.account_id,e.currency HAVING SUM(l.debit-l.credit)<>0 ORDER BY l.account_id,e.currency LIMIT 200`).all()).results;
  return {opening_date:OPENING_DATE,balances:rows};
}

/** M10: owner or admin. Moves money between two cash-type accounts of one currency; nothing is created or lost. */
export async function transferBetweenAccounts(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx);await requireSource(ctx,'account_transfer');
  const v=fields(input,['transfer_id','from_account_id','to_account_id','currency','amount','posting_date']);
  if(!isId(v.transfer_id))return invalid('transfer_id must be a ULID');
  if(v.from_account_id===v.to_account_id)return invalid('transfer needs two different accounts');
  const from=await cashAccount(ctx,v.from_account_id,'source'),to=await cashAccount(ctx,v.to_account_id,'destination'),c=cur(v.currency),amount=amt(v.amount),day=date(v.posting_date);
  if(day>cairoToday(ctx.now))return invalid('posting date cannot be in the future');
  return postJournal(ctx,{source_type:'account_transfer',source_id:v.transfer_id,posting_kind:'transfer',posting_date:day,currency:c,reversal_of:null,lines:[line(to.id,c,amount,0),line(from.id,c,0,amount)]});
}

/** M8: owner or admin. The gateway or bank keeps a fee out of a recorded payment: expense up, the payment's account down. One fee per payment. */
export async function recordGatewayFee(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx);await requireSource(ctx,'gateway_fee');
  const v=fields(input,['payment_id','amount']);
  // QA 5 ديسمبر: «رسوم البوابة» و«ترحيل قيد» بيقبلوا رقم الدفعة الظاهر PAY/YYYY/NNNNN زي الـULID الداخلي.
  const paymentId=await paymentIdFrom(ctx,v.payment_id,'payment_id');
  const amount=amt(v.amount);
  const p=await ctx.db.prepare(`SELECT p.id,p.amount,p.currency,p.paid_at,COALESCE(p.account_id,'la_cash') AS account_id,
    EXISTS(SELECT 1 FROM payment_reversals r JOIN payment_reversal_receipts s ON s.id=r.id WHERE r.payment_id=p.id) AS reversed
    FROM payments p WHERE p.id=?1 AND p.deleted_at IS NULL`).bind(paymentId).first<{id:string;amount:number;currency:Currency;paid_at:string;account_id:string;reversed:number}>();
  if(!p||p.reversed)return conflict('payment unavailable for a gateway fee');
  if(amount>p.amount)return invalid('fee cannot exceed the payment');
  const cat=await ctx.db.prepare("SELECT id FROM financial_category_history WHERE category_id='fc_gateway_fees' AND active=1 ORDER BY version DESC LIMIT 1").first<{id:string}>();
  if(!cat)return conflict('gateway fee category unavailable');
  await cashAccount(ctx,p.account_id,'payment');
  const feeAccount=await ctx.db.prepare('SELECT account_id FROM financial_category_history WHERE id=?1').bind(cat.id).first<{account_id:string}>();
  return postJournal(ctx,{source_type:'gateway_fee',source_id:p.id,posting_kind:'fee',posting_date:cairoToday(new Date(p.paid_at)),currency:p.currency,reversal_of:null,
    lines:[line(feeAccount!.account_id,p.currency,amount,0,cat.id),line(p.account_id,p.currency,0,amount)]});
}

/** M11: statement balance (typed by the owner or admin from the bank or gateway statement) against the ledger balance up to the end of the month.
 * Append-only: each check is a new row; the difference is computed in SQL from posted journals, per currency, never summed across currencies. */
const PERIOD=/^\d{4}-(0[1-9]|1[0-2])$/;
const LEDGER_BAL=`SELECT COALESCE(SUM(l.debit-l.credit),0) AS b FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id
  WHERE l.account_id=?1 AND l.currency=?2 AND e.status='posted' AND e.posting_date<=?3||'-31'`;
export async function reconcileAccount(ctx:Ctx,input:unknown){
  const args=await ledgerAuth(ctx);
  const v=fields(input,['account_id','currency','period','statement_balance']),a=await cashAccount(ctx,v.account_id,'reconciled'),c=cur(v.currency);
  if(typeof v.period!=='string'||!PERIOD.test(v.period))return invalid('period must be YYYY-MM');
  const st=typeof v.statement_balance==='number'&&Number.isSafeInteger(v.statement_balance)?v.statement_balance:invalid('integer minor units required');
  const ledger=(await ctx.db.prepare(LEDGER_BAL).bind(a.id,c,v.period).first<{b:number}>())!.b,diff=st-ledger,id=ulid(),at=ctx.now.toISOString();
  guardActor(ctx,args);
  ctx.tx.assert('SELECT 1 WHERE ('+LEDGER_BAL+')=?4',[a.id,c,v.period,ledger]);
  ctx.tx.run('INSERT INTO account_reconciliations(id,account_id,currency,period,statement_balance,ledger_balance,difference,reconciled,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)',
    [id,a.id,c,v.period,st,ledger,diff,diff===0?1:0,at,ctx.tx.actor],{entity:'account_reconciliations',entityId:id,action:'create',after:{account_id:a.id,currency:c,period:v.period,statement_balance:st,ledger_balance:ledger,difference:diff}});
  try{await ctx.tx.commit();}catch(e){if(ledgerConflict(e))return conflict('ledger changed while reconciling; retry');throw e;}
  return {reconciliation_id:id,account_id:a.id,currency:c,period:v.period,statement_balance:st,ledger_balance:ledger,difference:diff,reconciled:diff===0};
}
/** One row per active cash-type account and currency with activity or a check: live ledger balance, the latest check, and whether the ledger moved since it. */
export async function listReconciliations(ctx:Ctx,input:unknown){
  await ledgerAuth(ctx);
  const v=fields(input,['period']);if(typeof v.period!=='string'||!PERIOD.test(v.period))return invalid('period must be YYYY-MM');
  const rows=(await ctx.db.prepare(`WITH pairs AS (
      SELECT a.id AS account_id,a.number,a.label,c.currency FROM ledger_accounts a JOIN (SELECT 'EGP' AS currency UNION ALL SELECT 'USD') c
      WHERE a.is_cash_type=1 AND a.account_type='asset' AND a.active=1)
    SELECT p.account_id,p.number,p.label,p.currency,
      (SELECT COALESCE(SUM(l.debit-l.credit),0) FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id WHERE l.account_id=p.account_id AND l.currency=p.currency AND e.status='posted' AND e.posting_date<=?1||'-31') AS ledger_balance,
      r.id AS reconciliation_id,r.statement_balance,r.ledger_balance AS checked_ledger_balance,r.difference,r.reconciled,r.created_at AS checked_at
    FROM pairs p LEFT JOIN account_reconciliations r ON r.id=(SELECT MAX(x.id) FROM account_reconciliations x WHERE x.period=?1 AND x.account_id=p.account_id AND x.currency=p.currency)
    WHERE r.id IS NOT NULL OR EXISTS(SELECT 1 FROM journal_lines l WHERE l.account_id=p.account_id AND l.currency=p.currency)
    ORDER BY (p.number IS NULL),p.number,p.label,p.currency LIMIT 200`).bind(v.period).all<{account_id:string;number:string|null;label:string;currency:string;ledger_balance:number;reconciliation_id:string|null;statement_balance:number|null;checked_ledger_balance:number|null;difference:number|null;reconciled:number|null;checked_at:string|null}>()).results;
  return {period:v.period,accounts:rows.map(r=>({account_id:r.account_id,number:r.number??null,label:r.label,currency:r.currency,ledger_balance:r.ledger_balance,
    check:r.reconciliation_id===null?null:{reconciliation_id:r.reconciliation_id,statement_balance:r.statement_balance,difference:r.difference,reconciled:r.reconciled===1,checked_at:r.checked_at,stale:r.checked_ledger_balance!==r.ledger_balance}}))};
}
