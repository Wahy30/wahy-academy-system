import { ApiError } from '../../contracts/api';
import { readFamilyStatement } from './family-statement';
import { markInvoiceReviewed } from './invoice-reviews';
import type { RouteHandler } from '../../contracts/module';
import * as s from './service';
import * as requests from './requests';
import * as reasons from './rejection-reasons';
import { readLedgerHealth } from './ledger-reconciliation';
import { anonymizeStaff } from './departments';
import { invalid, readJson } from './validation';
import { readInvoicePage, addInvoiceNote as addNote } from './invoice-page';
export * from './finance-api';
export * from './corrections-api';
export * from './credit-notes-api';
export * from './ledger-api';
type C=Parameters<RouteHandler>[0];
function ctx(c:C):s.Ctx{if(!c.var.auth)throw new ApiError('unauthorized','login required');return {db:c.env.DB,tx:c.var.tx,auth:c.var.auth,now:new Date()};}
export const record:RouteHandler=async c=>c.json(await s.record(ctx(c),await readJson(c.req.raw)));
export const invoices:RouteHandler=async c=>c.json(await s.list(ctx(c),'invoices',c.req.queries()));
export const invoiceDocument:RouteHandler=async c=>c.json(await s.invoiceDocument(ctx(c),c.req.param('id')!),200,{'Cache-Control':'no-store'});
// صفحة الفاتورة (التصميم #18) — قراءة واحدة، والأهلية محسوبة على السيرفر (قرار أحمد 1:40 ص).
// كشف حساب الأسرة (طلب أحمد 5 ديسمبر، المجموعة 1): قراءة واحدة للفواتير والدفعات والإشعارات والمرتجعات والإجماليات.
// «تمت المراجعة» (أحمد 5 ديسمبر، المجموعة 2).
export const reviewInvoice:RouteHandler=async c=>c.json(await markInvoiceReviewed(ctx(c),c.req.param('id')!,await readJson(c.req.raw)),200);
export const familyStatement:RouteHandler=async c=>c.json(await readFamilyStatement(ctx(c),c.req.param('id')!),200,{'Cache-Control':'no-store'});
export const invoicePage:RouteHandler=async c=>c.json(await readInvoicePage(ctx(c),c.req.param('id')!),200,{'Cache-Control':'no-store'});
export const addInvoiceNote:RouteHandler=async c=>c.json(await addNote(ctx(c),c.req.param('id')!,await readJson(c.req.raw)));
export const payments:RouteHandler=async c=>c.json(await s.list(ctx(c),'payments',c.req.queries()));
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export const ledgerHealth:RouteHandler=async c=>c.json(await readLedgerHealth(ctx(c)));
// E2: endpoint determines the decision; callers cannot supply or override it.
export const createRequest:RouteHandler=async c=>{
  const r=await requests.createRequest(ctx(c),await readJson(c.req.raw));
  return c.json({request_id:r.request_id,status:r.status});
};
async function decide(c:C,decision:'confirm'|'reject'){
  const context=ctx(c);requests.requireDecisionAdmin(context);
  const body=await readJson(c.req.raw);
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>decision==='confirm'?k!=='duplicate_ack':!['reason_code','reason_note'].includes(k)))return invalid('invalid payment request decision');
  return c.json(await requests.decide(context,c.req.param('id')!,{decision,...body}));
}
export const confirmRequest:RouteHandler=c=>decide(c,'confirm');
export const rejectRequest:RouteHandler=c=>decide(c,'reject');
export const listRequests:RouteHandler=async c=>c.json(await requests.listRequests(ctx(c),c.req.queries()));
export const listMyRequests:RouteHandler=async c=>c.json(await requests.listMyRequests(ctx(c),c.req.queries()));
export const listRejectionReasons:RouteHandler=async c=>c.json(await reasons.list(ctx(c),c.req.queries()));
export const createRejectionReason:RouteHandler=async c=>{
  const context=ctx(c);reasons.requireReasonAdmin(context);return c.json(await reasons.create(context,await readJson(c.req.raw)),201);
};
export const patchRejectionReason:RouteHandler=async c=>{
  const context=ctx(c);reasons.requireReasonAdmin(context);return c.json(await reasons.patch(context,c.req.param('code')!,await readJson(c.req.raw)));
};
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export const staffAnonymize:RouteHandler=async c=>c.json(await anonymizeStaff(ctx(c),c.req.param('id'),await readJson(c.req.raw)));
