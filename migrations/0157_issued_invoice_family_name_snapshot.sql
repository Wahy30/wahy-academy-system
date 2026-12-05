-- Billed-to name snapshot on the issued invoice (decision 5 Dec 2026). Forward-only.
-- The document reads the name it was issued with, never the live family directory. Written on the issue path only:
-- no update, no merge, no repair script, no backfill after this migration.
ALTER TABLE invoices ADD COLUMN family_name_snapshot TEXT;
-- خمس قيم بس: named / unnamed / erased / restricted + backfilled (الصفوف اللي اتعبّت وقت الترحيل، للتدقيق فقط).
-- القيمة السادسة مستحيلة، فأي غلط كتابة بيرفضه الجدول نفسه.
ALTER TABLE invoices ADD COLUMN family_name_state_snapshot TEXT
  CHECK (family_name_state_snapshot IN ('named','unnamed','erased','restricted','backfilled'));
-- تعبئة الصفوف القديمة مرة واحدة من الحالة وقت الترحيل: الممسوح/المحذوف «erased» بدون اسم، والفاضي «unnamed»،
-- واللي ليه اسم «backfilled» (بيتعرض عادي من غير أي لافتة). صف من غير أسرة يفضل NULL ← المستند يقفل.
UPDATE invoices SET
  family_name_state_snapshot = (SELECT CASE
      WHEN f.anonymized_at IS NOT NULL OR f.deleted_at IS NOT NULL THEN 'erased'
      WHEN TRIM(COALESCE(f.parent_name,'')) = '' THEN 'unnamed'
      ELSE 'backfilled' END
    FROM families f WHERE f.id = invoices.family_id),
  family_name_snapshot = (SELECT CASE
      WHEN f.anonymized_at IS NOT NULL OR f.deleted_at IS NOT NULL THEN NULL
      WHEN TRIM(COALESCE(f.parent_name,'')) = '' THEN NULL
      ELSE f.parent_name END
    FROM families f WHERE f.id = invoices.family_id)
WHERE family_name_state_snapshot IS NULL;
