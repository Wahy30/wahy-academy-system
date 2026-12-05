// Billing owns all catalog writes; owner-only. No routes or adapter activation from untrusted input.
import { ulid } from '../../shared/ulid';
import { invalid,conflict } from './validation';
import { ApiError } from '../../contracts/api';
import type { Ctx } from './service';
import { fields,code,ref,label,flag,ledgerAuth,ledgerReadAuth,guardActor,commitCatalog } from './ledger-common';

const TYPES=['asset','liability','equity','revenue','expense','contra_revenue'] as const;
const CATEGORY_TYPES=['revenue','expense','contra_revenue'] as const;
type AccountType=(typeof TYPES)[number];
type CategoryType=(typeof CATEGORY_TYPES)[number];
interface Account{
  number?:string|null;id:string;code:string;label:string;account_type:AccountType;active:number;updated_at:string;is_cash_type?:number}
interface Category{id:string;category_type:CategoryType}
interface Version{id:string;category_id:string;version:number;label:string;account_id:string;active:number}
const account=(db:D1Database,id:string)=>db.prepare('SELECT id,code,number,label,account_type,active,updated_at FROM ledger_accounts WHERE id=?1').bind(id).first<Account>();
const current=(db:D1Database,id:string)=>db.prepare('SELECT id,category_id,version,label,account_id,active FROM financial_category_history WHERE category_id=?1 ORDER BY version DESC LIMIT 1').bind(id).first<Version>();
const category=(db:D1Database,id:string)=>db.prepare('SELECT id,category_type FROM financial_categories WHERE id=?1').bind(id).first<Category>();
function type(v:unknown):AccountType{if(!TYPES.includes(v as AccountType))return invalid('invalid account type');return v as AccountType;}
function categoryType(v:unknown):CategoryType{if(!CATEGORY_TYPES.includes(v as CategoryType))return invalid('invalid category type');return v as CategoryType;}
export async function createLedgerAccount(ctx:Ctx,input:unknown){
  // M7: optional is_cash_type marks an account (cash, bank, gateway, wallet) that can receive and pay money. Asset accounts only.
  const rest=input&&typeof input==='object'&&!Array.isArray(input)?{...(input as Record<string,unknown>)}:input,cashRaw=rest&&typeof rest==='object'?(rest as Record<string,unknown>).is_cash_type:undefined;
  if(rest&&typeof rest==='object')delete (rest as Record<string,unknown>).is_cash_type;
  const actor=await ledgerAuth(ctx,true),v=fields(rest,['code','label','account_type','active','number']),id=ulid(),at=ctx.now.toISOString(),c=code(v.code),name=label(v.label),kind=type(v.account_type),active=flag(v.active);
  // قرار أحمد (رِلي المنسق 5:43 ص): رقم محاسبي إلزامي وفريد — مفيش حساب من غير رقم ومفيش تكرار.
  const num=accountNumber(v.number);
  if(cashRaw!==undefined&&typeof cashRaw!=='boolean')return invalid('is_cash_type must be boolean');
  const cashType=cashRaw===true?1:0;
  if(cashType===1&&kind!=='asset')return invalid('only an asset account can be a cash-type account');
  guardActor(ctx,actor);
  if(await ctx.db.prepare('SELECT 1 FROM ledger_accounts WHERE number=?1').bind(num).first())return conflict('رقم الحساب المحاسبي مستخدم بالفعل في حساب تاني.');
  ctx.tx.run('INSERT INTO ledger_accounts(id,code,label,account_type,active,created_at,created_by,updated_at,is_cash_type,number) VALUES(?1,?2,?3,?4,?5,?6,?7,?6,?8,?9)',[id,c,name,kind,active,at,ctx.tx.actor,cashType,num],{entity:'ledger_accounts',entityId:id,action:'create',after:{code:c,number:num,label:name,account_type:kind,active,is_cash_type:cashType}});
  await commitCatalog(ctx);return {account_id:id};
}
export async function updateLedgerAccount(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx,true),v=fields(input,['account_id','label','active','expected_updated_at']),id=ref(v.account_id),name=label(v.label),active=flag(v.active),old=await account(ctx.db,id);
  if(!old||old.updated_at!==v.expected_updated_at)return conflict('account changed');
  if(old.label===name&&old.active===active)return {account_id:id};
  guardActor(ctx,actor);ctx.tx.assert('SELECT 1 FROM ledger_accounts WHERE id=?1 AND updated_at=?2 AND label=?3 AND active=?4',[id,old.updated_at,old.label,old.active]);
  ctx.tx.run('UPDATE ledger_accounts SET label=?2,active=?3,updated_at=?4 WHERE id=?1',[id,name,active,ctx.now.toISOString()],{entity:'ledger_accounts',entityId:id,action:'update',before:{label:old.label,active:old.active},after:{label:name,active}});
  await commitCatalog(ctx);return {account_id:id};
}
/** رقم الحساب المحاسبي: ٤ أرقام على الأقل، أرقام لاتينية بس، ومفيش تكرار (قرار 5:43 ص). */
function accountNumber(v:unknown){
  // بند ٦: ٤ أرقام إنجليزي بالظبط، من غير trim صامت: أي مسافة أو حرف بيترفض برسالة.
  if(typeof v!=='string'||!/^[0-9]{4}$/.test(v))throw new ApiError('validation','رقم الحساب المحاسبي لازم ٤ أرقام إنجليزي بالظبط (مثال 1110)، من غير مسافات.');
  return v;
}
function stageVersion(ctx:Ctx,id:string,version:number,name:string,accountId:string,active:number){
  const versionId=ulid();
  ctx.tx.run('INSERT INTO financial_category_history(id,category_id,version,label,account_id,active,created_at,created_by) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)',[versionId,id,version,name,accountId,active,ctx.now.toISOString(),ctx.tx.actor],{entity:'financial_category_history',entityId:versionId,action:'create',after:{category_id:id,version,label:name,account_id:accountId,active}});
  return versionId;
}
async function checkMapping(ctx:Ctx,accountId:string,kind:CategoryType,active:number){
  const a=await account(ctx.db,accountId);if(!a||a.account_type!==kind||(active===1&&a.active!==1))return conflict('invalid category mapping');
}
export async function createFinancialCategory(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx,true),v=fields(input,['code','category_type','label','account_id','active']),id=ulid(),c=code(v.code),kind=categoryType(v.category_type),name=label(v.label),accountId=ref(v.account_id),active=flag(v.active);
  await checkMapping(ctx,accountId,kind,active);guardActor(ctx,actor);
  ctx.tx.run('INSERT INTO financial_categories(id,code,category_type,created_at,created_by) VALUES(?1,?2,?3,?4,?5)',[id,c,kind,ctx.now.toISOString(),ctx.tx.actor],{entity:'financial_categories',entityId:id,action:'create',after:{code:c,category_type:kind}});
  const versionId=stageVersion(ctx,id,1,name,accountId,active);await commitCatalog(ctx);return {category_id:id,version_id:versionId,version:1};
}
export async function reviseFinancialCategory(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx,true),v=fields(input,['category_id','expected_version','label','account_id','active']),id=ref(v.category_id),name=label(v.label),accountId=ref(v.account_id),active=flag(v.active);
  const c=await category(ctx.db,id),old=await current(ctx.db,id);
  if(!c||!old||old.version!==v.expected_version||!Number.isSafeInteger(old.version+1))return conflict('category changed');
  await checkMapping(ctx,accountId,c.category_type,active);
  if(old.label===name&&old.account_id===accountId&&old.active===active)return {category_id:id,version_id:old.id,version:old.version};
  guardActor(ctx,actor);const version=old.version+1,versionId=stageVersion(ctx,id,version,name,accountId,active);
  await commitCatalog(ctx);return {category_id:id,version_id:versionId,version};
}
/** New source types are registered inactive; activation is an owner operation after reviewed adapter approval.
 * Phase A has no posting adapters. The owner must not activate a source for production until its adapter is reviewed.
 */
export async function registerFinancialSource(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx,true),v=fields(input,['code']),c=code(v.code),id=ulid(),at=ctx.now.toISOString();
  guardActor(ctx,actor);
  ctx.tx.run('INSERT INTO financial_source_types(id,code,active,created_at,created_by,updated_at) VALUES(?1,?2,0,?3,?4,?3)',[id,c,at,ctx.tx.actor],{entity:'financial_source_types',entityId:id,action:'create',after:{code:c,active:0}});
  await commitCatalog(ctx);return {source_type_id:id};
}
/** Owner-only read of the source switches (code, on/off, version stamp for the optimistic check). */
export async function listFinancialSources(ctx:Ctx){
  await ledgerAuth(ctx,true);
  const r=await ctx.db.prepare('SELECT code,active,updated_at FROM financial_source_types ORDER BY code').all<{code:string;active:number;updated_at:string}>();
  return {sources:r.results.map(x=>({code:x.code,active:x.active===1,updated_at:x.updated_at}))};
}
export async function setFinancialSourceActive(ctx:Ctx,input:unknown){
  const actor=await ledgerAuth(ctx,true),v=fields(input,['source_type','active','expected_updated_at']),c=code(v.source_type),active=flag(v.active);
  const old=await ctx.db.prepare('SELECT id,active,updated_at FROM financial_source_types WHERE code=?1').bind(c).first<{id:string;active:number;updated_at:string}>();
  if(!old||old.updated_at!==v.expected_updated_at)return conflict('source type changed');
  if(old.active===active)return {source_type_id:old.id};
  guardActor(ctx,actor);ctx.tx.assert('SELECT 1 FROM financial_source_types WHERE id=?1 AND updated_at=?2 AND active=?3',[old.id,old.updated_at,old.active]);
  ctx.tx.run('UPDATE financial_source_types SET active=?2,updated_at=?3 WHERE id=?1',[old.id,active,ctx.now.toISOString()],{entity:'financial_source_types',entityId:old.id,action:'update',before:{active:old.active},after:{active}});
  await commitCatalog(ctx);return {source_type_id:old.id};
}
/** M7: owner or admin read of the active cash-type accounts a payment can be received into (no version stamps). */
export async function listCashAccounts(ctx:Ctx){
  await ledgerAuth(ctx);
  const r=await ctx.db.prepare("SELECT id,code,number,label FROM ledger_accounts WHERE active=1 AND is_cash_type=1 AND account_type='asset' ORDER BY (number IS NULL),number,code LIMIT 100").all<{id:string;code:string;number:string|null;label:string}>();
  return {accounts:r.results.map(a=>({account_id:a.id,code:a.code,number:a.number??null,label:a.label}))};
}
/** M6: read of the account catalog (owner + accountant per the 4-0 vote, 5 Dec 2026), with the version stamp the update needs. */
export async function listLedgerAccounts(ctx:Ctx){
  await ledgerReadAuth(ctx);
  const r=await ctx.db.prepare('SELECT id,code,number,label,account_type,active,updated_at,is_cash_type FROM ledger_accounts ORDER BY (number IS NULL),number,code LIMIT 500').all<Account>();
  return {accounts:r.results.map(a=>({account_id:a.id,code:a.code,number:a.number??null,label:a.label,account_type:a.account_type,active:a.active===1,is_cash_type:a.is_cash_type===1,updated_at:a.updated_at}))};
}
