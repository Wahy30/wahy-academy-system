// «تمت المراجعة» (طلب أحمد 5 ديسمبر 8:30 ص، المجموعة 2): علامة مراجعة على الفاتورة الصادرة،
// سجل ملحق بس — مين راجع وامتى ونص اختياري. الصلاحية مستقلة (billing.review) عشان المحاسب يراجع
// من غير أي صلاحية فلوس تتحرك.
import { ApiError } from '../../contracts/api';
import { scopeFor } from '../../contracts/permissions';
import type { Role } from '../../contracts/types';
import { ulid } from '../../shared/ulid';
import type { Ctx } from './service';
import { invalid, isId } from './validation';

export interface InvoiceReview {
  invoice_id: string; reviewed_at: string; reviewed_by: string; reviewer_name: string | null; note: string | null;
}
export const REVIEW_SQL = `SELECT r.invoice_id,r.reviewed_at,r.reviewed_by,u.name AS reviewer_name,r.note
  FROM invoice_reviews r LEFT JOIN users u ON u.id=CASE WHEN r.reviewed_by LIKE 'user:%' THEN substr(r.reviewed_by,6) ELSE r.reviewed_by END
  WHERE r.invoice_id=?1`;
export const reviewRole = (ctx: Ctx): Role | null => {
  const p = ctx.auth.principal;
  return p.kind === 'user' ? p.role : null;
};
export const canReview = (ctx: Ctx): boolean => {
  const role = reviewRole(ctx);
  return role !== null && scopeFor(role, 'billing.review') === 'all';
};
export async function readInvoiceReview(ctx: Ctx, invoiceId: string): Promise<InvoiceReview | null> {
  return (await ctx.db.prepare(REVIEW_SQL).bind(invoiceId).first<InvoiceReview>()) ?? null;
}
export async function markInvoiceReviewed(ctx: Ctx, id: string, input: unknown) {
  if (!canReview(ctx)) throw new ApiError('forbidden', 'review requires the billing review permission');
  if (!isId(id)) return invalid('invalid invoice id');
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>).note : undefined;
  const note = typeof raw === 'string' ? raw.trim() : '';
  if (note !== '' && Array.from(note).length > 500) return invalid('review note must be 1..500 characters');
  const inv = await ctx.db.prepare('SELECT id,status FROM invoices WHERE id=?1 AND deleted_at IS NULL').bind(id).first<{ id: string; status: string }>();
  if (!inv) throw new ApiError('not_found', 'invoice not found');
  // فاتورة ملغية أو مسودة مش محتاجة مراجعة: المراجعة على الصادرة بس.
  if (inv.status === 'void') throw new ApiError('conflict', 'a void invoice cannot be reviewed', 'invalid_state');
  const existing = await ctx.db.prepare('SELECT reviewed_at FROM invoice_reviews WHERE invoice_id=?1').bind(id).first<{ reviewed_at: string }>();
  if (existing) throw new ApiError('conflict', 'invoice already reviewed', 'duplicate_record');
  const at = ctx.now.toISOString(), rowId = ulid(), actor = ctx.tx.actor;
  ctx.tx.run(
    'INSERT INTO invoice_reviews(id,invoice_id,reviewed_at,reviewed_by,note,created_at,created_by,updated_at) VALUES(?1,?2,?3,?4,?5,?3,?4,?3)',
    [rowId, id, at, actor, note === '' ? null : note],
    { entity: 'invoices', entityId: id, action: 'review', after: { reviewed_at: at, note: note === '' ? null : note } },
  );
  await ctx.tx.commit();
  return { invoice_id: id, reviewed_at: at, reviewed_by: actor, note: note === '' ? null : note };
}
