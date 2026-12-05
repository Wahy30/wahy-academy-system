// سجل الخصوصية — مصدر واحد لتصنيف كل عمود في الجداول اللي فيها بيانات أسرة (CLAUDE.md §٤ «شكل كل وحدة»).
// أسماء أعمدة بس — مفيش أي بيانات هنا.
//
// القاعدة (بيفرضها test/privacy-registry.test.ts):
// - أي جدول فيه عمود family_id أو *_family_id لازم يبقى هنا، وكل عمود فيه متصنف personal أو other.
// - كل عمود personal بيتمسح بالإخفاء (لقيمة `cleared`) على الكارت وكل الكروت اللي اتدمجت فيه،
//   ولو `guarded` ← trigger بيرفض كتابته بقيمة حقيقية على كارت متخفي.
// - أسماء الأعمدة الشخصية بتدخل تلقائي في PERSONAL_FIELDS (منع البيانات الشخصية في الأحداث والـ jobs + إخفاء الـ audit).
// عمود جديد = سطر هنا + (لو guarded) trigger في migration جديدة — والتيست بيفشل لو نسيت أي واحد.

export type Cleared = 'null' | 'redacted';
export interface PersonalColumn {
  cleared: Cleared;
  /** trigger في الـ DB بيرفض قيمة حقيقية على كارت متخفي. false = لسه مش محمي (مع سبب في التعليق). */
  guarded: boolean;
}
/**
 * صاحب البيانات الشخصية في الجدول:
 * - family (الافتراضي): بيتمسح بإخفاء هوية الأسرة على الكارت وكل الكروت اللي اتدمجت فيه (التيستات المولّدة).
 * - teacher: بيانات المدرس نفسه (مهمة ٥). مفيش إخفاء هوية لمدرس لسه — TODO(قرار المالك): لو اتطلب مسح بيانات مدرس.
 */
// proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
export type PrivacySubject = 'family' | 'teacher' | 'staff';
export interface TablePrivacy {
  /** الوحدة اللي بتكتب في الجدول (الكاتب الوحيد). */
  owner: string;
  subject?: PrivacySubject;
  personal: Record<string, PersonalColumn>;
  /** باقي الأعمدة — مش شخصية (مفاتيح، تواريخ، أرقام مجمعة، cache). */
  other: readonly string[];
  /** append-only (trigger بيرفض أي تعديل غير المسح) — التيست المولّد بيقبل رسالة append-only كرفض. */
  appendOnly?: boolean;
}

const BASE = ['id', 'created_at', 'created_by', 'updated_at', 'deleted_at'] as const;
const N: PersonalColumn = { cleared: 'null', guarded: true };
const R: PersonalColumn = { cleared: 'redacted', guarded: true };

export const PRIVACY_REGISTRY: Record<string, TablePrivacy> = {
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  daily_stats: { owner: 'reports', personal: {}, appendOnly: true, other: ['stat_date','metric_key','currency','value','source_version'] },
  // Billing A: no free text or raw payment references; retain financial facts on erasure.
  ledger_accounts: { owner: 'billing', personal: {}, other: ['id', 'code', 'number', 'label', 'account_type', 'active', 'created_at', 'created_by', 'updated_at', 'is_cash_type'] },
  financial_categories: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'code', 'category_type', 'created_at', 'created_by'] },
  financial_category_history: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'category_id', 'version', 'label', 'account_id', 'active', 'created_at', 'created_by'] },
  financial_source_types: { owner: 'billing', personal: {}, other: ['id', 'code', 'active', 'created_at', 'created_by', 'updated_at'] },
  fx_source_settings: { owner: 'billing', personal: {}, other: ['code', 'enabled', 'created_at', 'created_by', 'updated_at', 'updated_by'] },
  period_lock_actions: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'period', 'version', 'action', 'created_at', 'created_by'] },
  period_locks: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'period', 'created_at', 'created_by'] },
  journal_entries: { owner: 'billing', personal: {}, other: ['id', 'source_type', 'source_id', 'posting_kind', 'posting_date', 'currency', 'reversal_of', 'status', 'posted_at', 'created_at', 'created_by', 'updated_at'] },
  journal_lines: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'entry_id', 'currency', 'account_id', 'category_version_id', 'debit', 'credit', 'reverses_line_id', 'created_at', 'created_by'] },
  invoice_drafts: { owner: 'billing', personal: {}, other: ['id','family_id','root_id','parent_id','reference','period_start','period_end','due_date','invoice_date','currency','subtotal','discount_mode','discount_value','invoice_discount','discount_total','total','cap_bps','created_at','created_by','updated_at','standard_cap_bps','owner_override'] },
  invoice_draft_lines: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','draft_id','subscription_id','currency','amount','discount_mode','discount_value','line_discount','invoice_discount','created_at','created_by'] },
  // 0142: ملاحظات داخلية على الفاتورة — نص موظفين، مش بيانات شخصية، وappend-only.
  invoice_notes: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','invoice_id','body','created_at','created_by'] },
  invoice_draft_history: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','draft_id','version','status','invoice_id','reason_code','created_at','created_by','cap_bps','standard_cap_bps','actor_role','owner_override'] },
  payment_reversals: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','reversal_reason','payment_id','amount','currency','mode','reason_code','original_journal_id','journal_id','idempotency_key_hash','created_at','created_by'] },
  payment_allocation_reversals: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','reversal_id','allocation_id','amount','currency','created_at','created_by'] },
  payment_reversal_receipts: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','created_at','created_by'] },
  credit_applications: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','origin_id','invoice_id','amount','currency','journal_id','idempotency_key_hash','created_at','created_by'] },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Staff retention/erasure remains unconfirmed (P03); no family or teacher erasure behavior changes.
  departments: { owner: 'billing', personal: {}, other: ['code','label_ar','expense_category_code','counts_as_acquisition_cost','active','payroll_backend','version','created_at','created_by','updated_at','updated_by'] },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // 0068 preserves the legacy CHECK: unlinked labels use REDACTED, linked labels remain null; reads mask both.
  staff_members: { owner: 'billing', subject: 'staff', personal: { display_label: { cleared: 'null', guarded: true } }, other: ['id','user_id','teacher_id','department_code','active','version','created_at','created_by','updated_at','updated_by','anonymized_at'] },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  // Opaque staff linkage is restricted to payroll; no copied names and no family-erasure behavior.
  staff_payroll_documents: { owner: 'billing', subject: 'staff', personal: {}, appendOnly: true, other: ['id','idempotency_key_hash','created_at','created_by'] },
  staff_payroll_history: { owner: 'billing', subject: 'staff', personal: {}, appendOnly: true, other: ['id','payroll_id','version','status','staff_member_id','staff_member_version','department_code','department_version','counts_as_acquisition_cost','category_code','currency','amount','period_start','period_end','journal_id','category_version_id','posting_date','reason_code','created_at','created_by','pay_type','sole_owner_exception','confirmed_at','confirmed_by','source_ref'] },
  payroll_documents: { owner: 'billing', subject: 'teacher', personal: {}, appendOnly: true, other: ['id','idempotency_key_hash','created_at','created_by'] },
  payroll_history: { owner: 'billing', subject: 'teacher', personal: {}, appendOnly: true, other: ['id','payroll_id','version','status','category_code','currency','amount','period_end','teacher_id','period_start','journal_id','category_version_id','posting_date','reason_code','created_at','created_by'] },
  payroll_payments: { owner: 'billing', subject: 'teacher', personal: {}, appendOnly: true, other: ['id','payroll_id','currency','amount','payment_date','journal_id','idempotency_key_hash','created_at','created_by'] },
  expenses: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','idempotency_key_hash','created_at','created_by'] },
  // Non-personal operational labels only, not PII detection; immutable and not family-linked. See DECISIONS.md before production.
  expense_history: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','expense_id','version','status','category_code','currency','amount','expense_date','payee_label','description','receipt_ref','journal_id','category_version_id','posting_date','reason_code','created_at','created_by'] },
  expense_payments: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','expense_id','currency','amount','payment_date','journal_id','idempotency_key_hash','created_at','created_by'] },
  ad_spend_postings: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','journal_id','posting_date','category_version_id','reason_code','created_at','created_by'] },
  ad_spend_accounts: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','platform','platform_account_id','currency','created_at','created_by'] },
  ad_spend_account_history: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','account_id','version','sync_start_date','active','created_at','created_by'] },
  ad_spend_observations: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','account_id','account_version','day','campaign_key','currency','amount','delta','previous_id','observed_at','idempotency_key_hash','created_at','created_by'] },
  ad_spend_entries: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','account_id','account_version','day','campaign_key','currency','amount','kind','source','reason_code','observation_id','observed_at','idempotency_key_hash','created_at','created_by'] },
  credit_notes: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','invoice_id','amount','currency','reason_code','journal','reference','idempotency_key_hash','created_at','created_by'] },
  credit_note_history: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','note_id','version','status','debt_reduction','credit_amount','journal_id','created_at','created_by'] },
  credit_ledger: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','source_type','source_id','origin_id','currency','amount','created_at','created_by'] },
  // لقطة اسم الأسرة على الفاتورة الصادرة: بيانات شخصية. عمود الحالة ميتاداتا عن الاسم فبيتصنّف معاه مش لوحده.
  // المسح = تصفير الاسم عند نهاية مدة الاحتفاظ (إعداد في settings، مش رقم في الكود) أو عند الإخفاء؛
  // والأرقام والمفاتيح والتواريخ بتفضل. الحارس: trigger invoices_family_name_anonymized_* (0158).
  // لقطة اسم الأسرة على الفاتورة الصادرة: بيانات شخصية، لكنها متجمدة عند الإصدار ومحكومة بمدة الاحتفاظ (إعداد في settings)
  // مش بمسار إخفاء الهوية — سطور الفواتير إثبات مالي ممنوع يتغير عند مسح الكارت (R3-09). الحجب وقت العرض من
  // family_name_hides، والتصفير من مسار الاحتفاظ. الحارس: trigger invoices_family_name_anonymized_* (0158).
  invoices: { owner: 'billing', personal: {}, other: [...BASE, 'family_id', 'reference', 'journal', 'period_start', 'period_end', 'due_date', 'invoice_date', 'currency', 'subtotal', 'discount_total', 'total', 'status', 'family_name_snapshot', 'family_name_state_snapshot'] },
  // سجل إخفاء اسم الأسرة: append-only (مفيش تعديل ولا حذف)، ومفيهوش أعمدة شخصية — الأسرة والسبب والمعتمِد.
  family_name_hides: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'family_id', 'reason', 'approved_by', 'approved_at', 'state', 'created_at', 'created_by', 'updated_at', 'updated_by'] },
  invoice_issuances: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'invoice_id', 'idempotency_key_hash', 'request_hash', 'created_at', 'created_by'] },
  invoice_lines: { owner: 'billing', personal: {}, other: [...BASE, 'invoice_id', 'subscription_id', 'currency', 'amount', 'discount_amount', 'kind'] },
  payment_posting_deferrals: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','payment_id','journal_id','original_date','posting_date','reason_code','period_lock_action_id','created_at','created_by'] },
  refund_posting_deferrals: { owner: 'billing', personal: {}, appendOnly: true, other: ['id','refund_id','journal_id','original_date','posting_date','reason_code','period_lock_action_id','created_at','created_by'] },
  payments: { owner: 'billing', personal: {}, other: [...BASE, 'family_id', 'kind', 'amount', 'currency', 'paid_at', 'idempotency_key_hash', 'request_hash', 'txn_ref_hash', 'account_id', 'journal', 'reference'] },
  account_reconciliations: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'account_id', 'currency', 'period', 'statement_balance', 'ledger_balance', 'difference', 'reconciled', 'created_at', 'created_by'] },
  refund_approval_cancellations: { owner: 'billing', personal: {}, appendOnly: true, other: ['approval_id', 'reason', 'cancelled_by', 'cancelled_at'] },
  refund_approvals: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'payment_id', 'amount', 'currency', 'reason_code', 'allocations_json', 'idempotency_key_hash', 'created_at', 'created_by', 'requester_actor','credit_lot_id'] },
  refunds: { owner: 'billing', personal: {}, appendOnly: true, other: ['id', 'payment_id', 'amount', 'currency', 'reason_code', 'allocations_json', 'idempotency_key_hash', 'created_at', 'created_by', 'approval_id','credit_lot_id'] },
  payment_allocations: { owner: 'billing', personal: {}, other: [...BASE, 'payment_id', 'invoice_id', 'currency', 'amount', 'invoice_status_after'] },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  payment_requests: { owner: 'billing', personal: { reason_note: N }, other: [...BASE, 'family_id', 'amount', 'currency', 'paid_at', 'idempotency_key_hash', 'request_hash', 'txn_ref_hash', 'status', 'decided_by', 'decided_at', 'reason_code', 'confirmed_payment_id', 'superseded_payment_id'] },
  ad_spend_daily: { owner: 'meta', personal: {}, other: [...BASE, 'date', 'account', 'campaign_id', 'adset_id', 'ad_id', 'spend', 'spend_charged', 'currency', 'egp_per_usd', 'impressions', 'conversations', 'leads'] },
  import_teacher_rows: { owner: 'teachers', subject: 'teacher', personal: { name: { cleared: 'null', guarded: false } }, other: [...BASE, 'import_id', 'row_number', 'job_id', 'status', 'reason_key', 'teacher_id', 'user_id', 'gender', 'subjects', 'languages', 'max_weekly_minutes', 'active'] },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  old_chat_batches: { owner: 'families', personal: {}, other: [...BASE, 'start_index', 'row_count', 'assignee_id', 'archive_key', 'archive_total', 'chunk_digest'] },
  old_chats: { owner: 'families', personal: { raw_text: N, parent_name: N, phone_e164: N }, other: [...BASE, 'batch_id', 'external_id', 'job_id', 'family_id', 'ai_category', 'priority', 'status', 'reason_key', 'ai_reserved_day', 'ai_reserved_neurons'] },
  import_family_rows: { owner: 'families', personal: { parent_name: N, email: N, next_step: N, phone_e164: N, phone2_e164: N, phone3_e164: N, phone4_e164: N, phone5_e164: N }, other: [...BASE, 'import_id', 'row_number', 'job_id', 'status', 'reason_key', 'family_id', 'assignee_id', 'source_key', 'next_step_at', 'timezone'] },
  import_child_rows: { owner: 'families', personal: { name: N }, other: [...BASE, 'import_id', 'row_number', 'job_id', 'status', 'reason_key', 'family_id', 'child_id', 'family_row_number', 'birth_year', 'level_key', 'goal_key', 'teacher_gender_pref'] },
  import_subscription_rows: { owner: 'subscriptions', personal: {}, other: [...BASE, 'import_id', 'row_number', 'job_id', 'status', 'reason_key', 'family_id', 'child_id', 'teacher_id', 'package_id', 'subscription_id', 'agreed_amount', 'currency', 'start_date', 'schedule_tz', 'schedules_json'] },
  families: {
    owner: 'families',
    personal: { parent_name: N, email: N, state_city: N, notes: N, next_step: R, priority_suggested_reason: N },
    other: [
      ...BASE, 'country', 'timezone', 'timezone_source', 'language', 'source_key', 'stage_key', 'stage_cached_at', 'priority',
      'priority_suggested', 'priority_suggested_at', 'next_step_at', 'assignee_id', 'lost_reason_key', 'disqualify_reason_key',
      'out_of_market', 'contact_opt_out', 'contact_opt_out_at', 'ads_opt_out', 'ads_opt_out_at', 'portal_auth_version', 'merged_into_id', 'anonymized_at',
    ],
  },
  family_stage_events: {
    owner: 'families',
    personal: {},
    other: ['id', 'created_at', 'created_by', 'family_id', 'stage_key', 'event_date', 'source', 'external_id'],
  },
  family_contacts: {
    owner: 'families',
    personal: { phone_e164: N },
    other: [...BASE, 'family_id', 'relation', 'is_primary', 'has_whatsapp'],
  },
  children: {
    owner: 'families',
    personal: { name: R, notes: N },
    other: [...BASE, 'family_id', 'birth_year', 'age_at', 'age_recorded_at', 'level_key', 'goal_key', 'teacher_gender_pref'],
  },
  qualification_answers: {
    owner: 'families',
    personal: { answer: R },
    other: [...BASE, 'family_id', 'question_key', 'answered_at'],
  },
  family_objections: {
    owner: 'families',
    personal: { note: N },
    other: [...BASE, 'family_id', 'objection_key', 'at'],
  },
  // Hashes only (no raw email or phone). Kept on erasure on purpose: the suppression list must survive so a erased contact is not messaged or targeted again. Retention is an owner decision.
  opt_out_suppression: { owner: 'families', personal: {}, other: ['id', 'channel', 'identity_kind', 'identity_hash', 'family_id', 'evidence', 'reason', 'lifted_at', 'lifted_by', 'created_at', 'created_by', 'updated_at', 'updated_by'] },
  // Hashes only; privacy removals are sent to Meta by the CAPI job, rows are kept as the ledger of what was sent.
  meta_audience_members: { owner: 'meta', personal: {}, other: ['audience_id', 'member_hash', 'audience_key', 'em_hash', 'ph_hash', 'family_id', 'first_sent_at', 'last_sent_at', 'removed_at', 'remove_error', 'created_at', 'created_by', 'updated_at', 'updated_by'] },
  ads_attribution: {
    owner: 'families',
    personal: { ctwa_clid: N },
    other: [
      ...BASE, 'family_id', 'preapproved_id', 'campaign_id', 'campaign_name', 'adset_id', 'adset_name', 'ad_id', 'ad_name',
      'platform', 'placement', 'ad_account', 'clicked_at', 'touch',
    ],
  },
  referrals: {
    owner: 'families',
    personal: {},
    other: [...BASE, 'referrer_family_id', 'referred_family_id', 'reward_status', 'reward_value', 'reward_currency', 'approved_by', 'approved_at'],
  },
  stage_history: {
    // الانتقالات نفسها (المفاتيح والتواريخ) بتفضل للتقارير؛ الملاحظة الحرة بس هي اللي بتتمسح (migration 0008 + 0011).
    owner: 'pipeline',
    personal: { note: N },
    other: [...BASE, 'family_id', 'from_stage_key', 'to_stage_key', 'reason_key', 'at', 'by_user_id', 'actor', 'prev_id', 'merged_from_family_id'],
    appendOnly: true,
  },
  tasks: {
    // مهمة ٦: نواة وحدة tasks بقت صاحبته — الإخفاء بيمسح العنوان ويلغي المفتوح (handler + redactRelated)، وtrigger 0015.
    owner: 'tasks',
    personal: { title: R },
    other: [...BASE, 'scope', 'family_id', 'subscription_id', 'teacher_id', 'type_key', 'due_at', 'assignee_id', 'status', 'template_id', 'dedupe_key', 'version'],
  },
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  task_write_requests: { owner: 'tasks', personal: {}, appendOnly: true, other: ['key_hash','request_hash','task_id','created_by','created_at'] },
  notification_queue: { owner: 'tasks', personal: {}, other: [...BASE, 'family_id', 'trial_id', 'kind', 'channel', 'template_key', 'language', 'dedupe_key', 'scheduled_at', 'expires_at', 'status', 'attempts', 'next_attempt_at', 'lease_until', 'lease_token', 'external_id', 'last_error_code'] },
  trials: {
    // مهمة ٦. فيه family_id و teacher_id: subject = family (خطة المدرس النص الحر بتتمسح بإخفاء الأسرة — trigger 0014).
    // TODO(backlog: registry بأكتر من subject): يبان في إخفاء المدرس لما يتبني (المواعيد والحالات بتفضل للأجور والتقارير).
    owner: 'trials',
    personal: { report_plan: R },
    other: [
      ...BASE, 'child_id', 'family_id', 'teacher_id', 'starts_at', 'duration_min', 'status', 'rescheduled_from_id',
      'group_link_sent_at', 'group_joined_at', 'report_level', 'report_lessons_per_week', 'report_submitted_at', 'offer_sent_at',
    ],
  },
  // ===== مهمة ٧ — الاشتراكات والحصص (subject: family — الدفع والدمج على مستوى الأسرة).
  // TODO(backlog: registry بأكتر من subject): فيهم teacher_id كمان — يبانوا في إخفاء المدرس لما يتبني (المواعيد والحالات بتفضل للأجور).
  subscriptions: {
    // ملاحظة الإيقاف/الإيقاف المؤقت الاختيارية نص حر ← شخصي (trigger 0017).
    owner: 'subscriptions',
    personal: { stop_note: R, pause_note: R },
    other: [
      ...BASE, 'child_id', 'family_id', 'teacher_id', 'package_id', 'price_list_id', 'agreed_amount', 'currency', 'source', 'status', 'start_date',
      'end_date', 'paused_at', 'pause_return_date', 'pause_id', 'pause_hold_until', 'pause_warning_on', 'pause_warned_at', 'pause_released_on', 'stop_reason_key', 'replaces_subscription_id', 'schedule_tz', 'lessons_generated_until',
    ],
  },
  lesson_conflicts: {
    // تضارب التوليد (M-03): ملاحظة الحل نص حر ← شخصي (trigger 0017).
    owner: 'subscriptions',
    personal: { note: R },
    other: [
      ...BASE, 'subscription_id', 'family_id', 'schedule_id', 'local_date', 'teacher_id', 'starts_at', 'duration_min', 'reason_key', 'status',
      'opened_at', 'resolution_key', 'resolved_lesson_id', 'resolved_at', 'resolved_by',
    ],
  },
  lessons: {
    // ملاحظة الحصة نص حر ← شخصي (بتتمسح بإخفاء الأسرة — trigger 0016).
    owner: 'subscriptions',
    personal: { note: R },
    other: [
      ...BASE, 'subscription_id', 'family_id', 'schedule_id', 'local_date', 'teacher_id', 'starts_at', 'duration_min', 'status', 'changed_by_party',
      'rescheduled_to_id', 'makeup_of_id',
      // 0091: لينك اجتماع الحصة (بتاع الأكاديمية/المدرس) — مش بيانات أسرة. ظهوره في الـ API لأصحاب subscriptions.attendance بس.
      'join_url',
    ],
  },
  // ===== المرحلة ٢ (أحمد، ٢٩ نوفمبر ٢٠٢٦) — المحادثات وتقرير التقدم والموافقات والمساعد (migration 0087).
  message_log: {
    // نص الرسالة والرقم والاسم ومعرّف ميتا شخصيين. الرقم بيفضل لحد ما الرسالة تتربط بكارت (والبحث بيه)، وبيتمسح بالإخفاء.
    owner: 'conversations',
    personal: { body: R, phone_e164: N, contact_name: N, ctwa_clid: N },
    other: [
      ...BASE, 'family_id', 'channel', 'direction', 'message_type', 'template_id', 'category', 'sent_via', 'status', 'error_code', 'business_number',
      'broadcast_id', 'at', 'by_user_id', 'external_id', 'provider_contact_id', 'ad_referral', 'ad_id', 'ad_campaign_id', 'attempts',
    ],
  },
  // ===== المرحلة ٣ (CLAUDE.md §١٠ ميتا): سجل التحويلات. مفيش عمود شخصي — الرقم والإيميل بيتشفروا وقت الإرسال ومبيتخزنوش.
  meta_events: {
    owner: 'meta',
    personal: {},
    other: [...BASE, 'family_id', 'event_key', 'source_id', 'idempotency_key', 'value_minor', 'currency', 'event_at', 'status', 'skip_reason', 'attempts',
      'next_attempt_at', 'last_error', 'sent_name', 'sent_at', 'trace_id', 'test_mode'],
  },
  // ===== المرحلة ٤: لينكات الدفع والإيميل والبوابة. مفيش عمود شخصي — العنوان والاسم بيتقروا من الكارت وقت الإرسال ومبيتخزنوش.
  payment_links: {
    owner: 'paylinks',
    personal: {},
    other: [...BASE, 'family_id', 'invoice_id', 'provider', 'mode', 'amount', 'currency', 'status', 'provider_invoice_id', 'url', 'provider_txn_id', 'error',
      'attempts', 'checks', 'next_check_at', 'expires_at', 'opened_at', 'paid_at', 'closed_at'],
  },
  email_log: {
    owner: 'email',
    personal: {},
    other: [...BASE, 'family_id', 'kind', 'template_key', 'ref_id', 'dedupe_key', 'status', 'skip_reason', 'attempts', 'next_attempt_at', 'last_error', 'external_id', 'sent_at'],
  },
  portal_logins: { owner: 'portal', personal: {}, other: [...BASE, 'family_id', 'status', 'expires_at', 'sent_at', 'used_at', 'error', 'portal_auth_version'] },
  portal_sessions: { owner: 'portal', personal: {}, other: [...BASE, 'family_id', 'token_hash', 'expires_at', 'revoked_at', 'portal_auth_version', 'login_id'] },
  whatsapp_windows: {
    // cache مشتق من message_log (تواريخ بس).
    owner: 'conversations',
    personal: {},
    other: [...BASE, 'family_id', 'last_client_msg_at', 'last_out_at', 'window_24h_until', 'window_72h_until', 'awaiting_since', 'escalated_at'],
  },
  broadcast_recipients: {
    owner: 'conversations',
    personal: {},
    other: [...BASE, 'broadcast_id', 'family_id', 'status', 'skip_reason', 'message_id'],
  },
  progress_reports: {
    // ملاحظات المدرس نص حر ← شخصي. الحفظ والتقييم بيفضلوا للتقارير.
    owner: 'subscriptions',
    personal: { teacher_notes: R },
    other: [
      ...BASE, 'subscription_id', 'family_id', 'child_id', 'teacher_id', 'month', 'memorized_from', 'memorized_to', 'level_key', 'rating', 'surah_completed',
      'status', 'submitted_at', 'reviewed_by', 'reviewed_at', 'sent_to_parent_at', 'sent_by', 'message_id',
    ],
  },
  referral_asks: {
    owner: 'families',
    personal: {},
    other: [...BASE, 'family_id', 'trigger', 'trigger_ref_id', 'asked_at', 'asked_by', 'outcome', 'outcome_at'],
  },
  testimonial_consents: {
    // الدليل (لينك/ملاحظة) والرأي نفسه شخصيين. الإخفاء بيسحب الموافقة كمان.
    owner: 'families',
    personal: { evidence_ref: R, content_ref: N },
    other: [...BASE, 'family_id', 'scope', 'includes_child_media', 'consent_given_at', 'recorded_by', 'method', 'withdrawn_at', 'withdrawn_by'],
  },
  assistant_drafts: {
    owner: 'assistant',
    personal: { body: R },
    other: [...BASE, 'family_id', 'kind', 'status', 'job_id', 'requested_by'],
  },
  // ===== مهمة ٥ — المدرسين (subject: teacher). مفيش مرجع لأسرة، فمفيش دمج ولا إخفاء أسرة هنا.
  // `guarded: false` لأن مفيش إخفاء هوية لمدرس لسه (مفيش trigger يتحط).
  teachers: {
    owner: 'teachers',
    subject: 'teacher',
    personal: { name: { cleared: 'redacted', guarded: false } },
    other: [...BASE, 'user_id', 'gender', 'subjects', 'languages', 'max_weekly_minutes', 'active', 'default_join_url'],
  },
  teacher_availability: {
    owner: 'teachers',
    subject: 'teacher',
    personal: {},
    other: [...BASE, 'teacher_id', 'weekday', 'start_local', 'end_local', 'tz'],
  },
  teacher_suspensions: {
    // H-03: سجل تعليق الطوارئ على الحساب (append-only) — مفيش نص حر.
    owner: 'teachers',
    subject: 'teacher',
    personal: {},
    other: [...BASE, 'teacher_id', 'user_id', 'suspended_at', 'lifted_at'],
  },
  teacher_rates: {
    // مالي مش شخصي — محمي بالصلاحيات (payroll.read: الإدارة + المدرس لنفسه بس).
    owner: 'teachers',
    subject: 'teacher',
    personal: {},
    other: [...BASE, 'teacher_id', 'rate_per_hour', 'currency', 'effective_from'],
  },
};

/** الجداول اللي بياناتها بتتمسح بإخفاء هوية الأسرة. */
export const isFamilySubject = (t: TablePrivacy) => (t.subject ?? 'family') === 'family';

/** أسماء الأعمدة الشخصية من السجل (بتدخل في PERSONAL_FIELDS). */
export const REGISTRY_PERSONAL_COLUMNS: readonly string[] = [
  ...new Set(Object.values(PRIVACY_REGISTRY).flatMap((t) => Object.keys(t.personal))),
];
