-- مراجعة الفواتير (طلب أحمد 5 ديسمبر، المجموعة 2): علامة «تمت المراجعة» على الفاتورة الصادرة.
-- سجل ملحق بس: مفيش تعديل ولا حذف؛ المراجعة بتتسجل مرة واحدة لكل فاتورة، ومين راجعها وامتى مسجلين.
CREATE TABLE invoice_reviews (
  id TEXT PRIMARY KEY NOT NULL,
  invoice_id TEXT NOT NULL UNIQUE REFERENCES invoices(id),
  reviewed_at TEXT NOT NULL CHECK(length(reviewed_at)=24 AND strftime('%Y-%m-%dT%H:%M:%fZ',reviewed_at) IS reviewed_at),
  reviewed_by TEXT NOT NULL,
  note TEXT CHECK(note IS NULL OR length(note) BETWEEN 1 AND 500),
  created_at TEXT NOT NULL,
  created_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_invoice_reviews_reviewed_at ON invoice_reviews(reviewed_at);
CREATE TRIGGER billing_invoice_reviews_no_delete BEFORE DELETE ON invoice_reviews
BEGIN SELECT RAISE(ABORT,'billing_invoice_review_append_only'); END;
CREATE TRIGGER billing_invoice_reviews_no_update BEFORE UPDATE ON invoice_reviews
BEGIN SELECT RAISE(ABORT,'billing_invoice_review_append_only'); END;
