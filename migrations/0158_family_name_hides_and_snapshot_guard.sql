-- Billed-to name snapshot: hides ledger + privacy guard (decision 5 Dec 2026). Forward-only.
-- سجل الإخفاء append-only: الإخفاء بيتشال بسطر جديد، مفيش تعديل ولا حذف. مفيش آلية إخفاء تانية.
CREATE TABLE family_name_hides(
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('hidden','lifted')),
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE TRIGGER family_name_hides_no_delete BEFORE DELETE ON family_name_hides BEGIN SELECT RAISE(ABORT,'append_only'); END;
CREATE TRIGGER family_name_hides_no_update BEFORE UPDATE ON family_name_hides BEGIN SELECT RAISE(ABORT,'append_only'); END;
-- الحارس: ممنوع تتكتب لقطة اسم حقيقية على أسرة مخفية بالفعل. مفيش أسرة مخفية النهاردة، فمفيش أي تغيير في السلوك.
CREATE TRIGGER invoices_family_name_anonymized_insert BEFORE INSERT ON invoices
WHEN NEW.family_name_snapshot IS NOT NULL
 AND EXISTS (SELECT 1 FROM families WHERE id = NEW.family_id AND anonymized_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'family_anonymized'); END;
CREATE TRIGGER invoices_family_name_anonymized_update BEFORE UPDATE ON invoices
WHEN NEW.family_name_snapshot IS NOT NULL
 AND EXISTS (SELECT 1 FROM families WHERE id = NEW.family_id AND anonymized_at IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'family_anonymized'); END;
-- ملاحظة: مسح الكارت مش بيلمس لقطة اسم الفاتورة — الفواتير إثبات مالي ثابت (R3-09)، والاسم بيتحجب وقت العرض
-- من family_name_hides، وبيتصفّر بمسار الاحتفاظ بعد المدة القانونية.
