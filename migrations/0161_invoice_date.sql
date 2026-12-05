-- تاريخ الفاتورة (قرار 5 ديسمبر 2026): عمود حقيقي، وهو **تاريخ القيد** — مفيش تاريخين لنفس المستند.
-- nullable + backfill، فالقيد التاريخي ما بيتحركش: تاريخ الفاتورة القديمة = تاريخ قيدها الفعلي الموجود.
-- الفواتير اللي مالها قيد مُرحّل (مسودة اتأكدت وما اترحلتش) بتاخد period_end زي ما كان متبع.
ALTER TABLE invoices ADD COLUMN invoice_date TEXT;
ALTER TABLE invoice_drafts ADD COLUMN invoice_date TEXT;
UPDATE invoices SET invoice_date = COALESCE(
  (SELECT MIN(j.posting_date) FROM journal_entries j
    WHERE j.source_type='invoice' AND j.source_id=invoices.id AND j.posting_kind='issue' AND j.status='posted'),
  period_end) WHERE invoice_date IS NULL;
UPDATE invoice_drafts SET invoice_date = period_end WHERE invoice_date IS NULL;

-- (1) حارس تأكيد المسودة: الشرط الوحيد إن القيد مُرحّل في فترة **مفتوحة**.
-- مقارنة posting_date بيوم إنشاء الفاتورة اتشالت من مسار المنع نهائيًا: مالهاش مقابل في أودو 19،
-- وكانت بتمنع فاتورة بتاريخ غير يوم إنشائها من إنها تتأكد.
-- ملاحظة: ledger_journal_insert_guard أصلاً بيرفض ترحيل أي قيد في شهر مقفول، والشرط ده بيعيد التأكيد على مستوى الفاتورة.
DROP TRIGGER billing_draft_confirm_journal_date;
CREATE TRIGGER billing_draft_confirm_journal_date BEFORE INSERT ON invoice_draft_history
WHEN NEW.status='confirmed' AND NOT EXISTS(SELECT 1 FROM journal_entries j JOIN invoices i ON i.id=j.source_id
 WHERE i.id=NEW.invoice_id AND j.source_type='invoice' AND j.posting_kind='issue' AND j.status='posted'
 AND NOT EXISTS(SELECT 1 FROM ledger_effective_period_locks p WHERE p.period=substr(j.posting_date,1,7)))
BEGIN SELECT RAISE(ABORT,'billing_draft_conflict'); END;

-- (2) تقرير الرصد ledger_legacy_invoice_posting_mismatches: مقارنة تاريخ القيد بيوم الإنشاء اتشالت من الـview كمان.
-- بعد ما بقى تاريخ القيد = تاريخ الفاتورة، والفترة المقفولة بتزحزح تاريخ القيد بشكل **مشروع** (زي أودو)،
-- المقارنة دي كانت بتطلع فروق كاذبة على كل فاتورة مؤرخة في شهر مقفول. الـview بقى يرصد فروق البنية بس
-- (النوع، العملة، العكس، عدد السطور، وقيم السطور)، وهو تقرير رصد مش بلوكر.
-- `instant` في ledger_legacy_invoice_facts فضل `created_at` زي ما هو: لحظة إنشاء المستند، مش تاريخ محاسبي.
DROP VIEW ledger_legacy_invoice_posting_mismatches;
CREATE VIEW ledger_legacy_invoice_posting_mismatches AS
SELECT j.id AS journal_id,d.id AS source_id FROM journal_entries j JOIN invoices d ON d.id=j.source_id
 WHERE j.source_type='invoice' AND j.source_id=d.id AND j.status='posted'
 AND (j.posting_kind<>'issue' OR j.currency<>d.currency OR j.reversal_of IS NOT NULL
 OR (j.posting_date IS NOT COALESCE(d.invoice_date,(SELECT date(d.created_at,printf('%+d minutes',c.offset_minutes)) FROM ledger_cairo_utc_offsets_v1 c WHERE d.created_at>=c.start_utc AND d.created_at<c.end_utc))
     AND NOT (substr(j.posting_date,9,2)='01' AND d.invoice_date IS NOT NULL AND j.posting_date>d.invoice_date
       AND EXISTS(SELECT 1 FROM ledger_effective_period_locks p WHERE p.period>=substr(d.invoice_date,1,7) AND p.period<substr(j.posting_date,1,7))))
 OR (SELECT COUNT(*) FROM journal_lines l WHERE l.entry_id=j.id)<>(SELECT COUNT(*) FROM ledger_legacy_invoice_expected_lines e WHERE e.source_id=d.id)
 OR EXISTS(SELECT 1 FROM ledger_legacy_invoice_expected_lines e WHERE e.source_id=d.id AND NOT EXISTS(
 SELECT 1 FROM ledger_legacy_actual_lines l WHERE l.entry_id=j.id AND l.currency=e.currency AND l.role_code=e.role_code AND l.is_category=e.is_category AND l.debit=e.debit AND l.credit=e.credit AND l.mapping_valid=1 AND l.reverses_line_id IS NULL)));

-- (3) الفاتورة المُرحّلة: تاريخ الفاتورة ثابت. تعديله بعد الترحيل بيغيّر تاريخ القيد ويبوّظ الشهر اللي اتقفل،
-- فبيترفض على مستوى الجدول — مش في الواجهة بس.
DROP TRIGGER IF EXISTS billing_invoice_date_immutable;
CREATE TRIGGER billing_invoice_date_immutable BEFORE UPDATE OF invoice_date ON invoices
WHEN NEW.invoice_date IS NOT OLD.invoice_date
 AND EXISTS(SELECT 1 FROM journal_entries j WHERE j.source_type='invoice' AND j.source_id=OLD.id AND j.posting_kind='issue' AND j.status='posted')
BEGIN SELECT RAISE(ABORT,'billing_invoice_date_conflict'); END;
