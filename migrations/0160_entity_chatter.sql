-- الشاتر الموحد (طلب أحمد 3 ديسمبر 2026، مرجع أودو 19 — 5 ديسمبر): جدول رسائل واحد لكل الكيانات + جدول أنشطة.
-- append-only زي سجل التدقيق: الصف المكتوب مبيتعدلش ومبيتمسحش. صفوف النظام (kind='system') بتتولد في نفس ترانزاكشن الإجراء نفسه.
CREATE TABLE entity_messages (
  id            TEXT PRIMARY KEY NOT NULL,
  entity_type   TEXT NOT NULL CHECK (entity_type IN ('invoice','invoice_draft','family','child','subscription','trial','teacher','payment','credit_note')),
  entity_id     TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 64),
  kind          TEXT NOT NULL CHECK (kind IN ('message','note','system')),
  body          TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  meta_json     TEXT CHECK (meta_json IS NULL OR json_valid(meta_json)),
  -- قاعدة أحمد (1 ديسمبر): كل سجل بيحمل مين عمله وامتى. الجدول append-only، فمحتاج created_* بس.
  created_by    TEXT NOT NULL CHECK (length(created_by) BETWEEN 3 AND 80),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_entity_messages_thread ON entity_messages(entity_type, entity_id, created_at, id);
CREATE TRIGGER entity_messages_no_update BEFORE UPDATE ON entity_messages
BEGIN SELECT RAISE(ABORT, 'entity_messages is append-only'); END;
CREATE TRIGGER entity_messages_no_delete BEFORE DELETE ON entity_messages
BEGIN SELECT RAISE(ABORT, 'entity_messages is append-only'); END;

-- الأنشطة: النوع من قائمة عامة (زي mail.activity.type في أودو)، والحالة على السجل نفسه.
CREATE TABLE entity_activities (
  id            TEXT PRIMARY KEY NOT NULL,
  entity_type   TEXT NOT NULL CHECK (entity_type IN ('invoice','invoice_draft','family','child','subscription','trial','teacher','payment','credit_note')),
  entity_id     TEXT NOT NULL CHECK (length(entity_id) BETWEEN 1 AND 64),
  activity_type TEXT NOT NULL CHECK (activity_type IN ('email','call','meeting','todo','document')),
  summary       TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 200),
  due_date      TEXT CHECK (due_date IS NULL OR (length(due_date) = 10 AND date(due_date, '+0 days') IS due_date)),
  assigned_to   TEXT CHECK (assigned_to IS NULL OR assigned_to GLOB 'user:?*'),
  state         TEXT NOT NULL CHECK (state IN ('open','done','cancelled')),
  done_at       TEXT,
  created_at    TEXT NOT NULL,
  created_by    TEXT NOT NULL CHECK (created_by GLOB 'user:?*'),
  updated_at    TEXT NOT NULL,
  updated_by    TEXT NOT NULL CHECK (updated_by GLOB 'user:?*')
);
CREATE INDEX idx_entity_activities_open ON entity_activities(entity_type, entity_id, state, due_date);
