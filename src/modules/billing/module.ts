// Partial Task 9 — Billing Slice 1 (A), UNREVIEWED. No live deployment before B and owner review.
import type { ModuleDef, ModuleImpl } from '../../contracts/module';
import * as api from './api';
import { onFamilyMerged, onFamilyAnonymized } from './handlers';
import { onStaffAnonymized } from './departments';
import { onLedgerInvoiceIssued,onLedgerPaymentRecorded,onLedgerPaymentRefunded } from './ledger-legacy';
import { onPaylinkPaid } from './gateway-requests';
import { fxRatesDaily } from './fx-rates-daily';
export const def: ModuleDef = {
  name: 'billing',
  routes: [
    { method:'POST', path:'/billing/payments', handler:'record', permission:'billing.recordPayment' },
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    { method:'POST', path:'/billing/staff-members/:id/anonymize', handler:'staffAnonymize', permission:'billing.recordPayment' },
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    { method:'GET', path:'/billing/prices', handler:'listPricesRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/prices', handler:'createPriceRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/prices/:id', handler:'readPriceConfirmationRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/prices/:id/withdraw', handler:'withdrawPriceRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/prices/:id/confirm', handler:'confirmPriceRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/invoices', handler:'invoices', permission:'billing.read' },
    { method:'GET', path:'/billing/payments', handler:'payments', permission:'billing.read' },
    // Ahmed 29 Nov 2026: overdue, reversal and refund screens (gate C re-checks owner/admin with the full finance grant set).
    { method:'GET', path:'/billing/overdue', handler:'overdueList', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/overdue/emit', handler:'overdueEmit', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/payments/:id/allocations', handler:'paymentAllocations', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/payment-allocations', handler:'paymentAllocationsByReference', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/invoices/:id/ledger', handler:'invoiceLedgerRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/payment-reversals', handler:'reversePaymentRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/refund-setup', handler:'refundSetup', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/refund-approvals', handler:'createRefundApprovalRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/refund-approvals/:id/cancel', handler:'cancelRefundApprovalRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/refunds', handler:'recordRefundRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/refunds/:id/cancel', handler:'cancelRefundRoute', permission:'billing.recordPayment' },
    // Ahmed 1 Dec 2026 (QA-I15 option A): credit notes, so refunds on confirmed invoices go through the note's credit (gate C).
    { method:'GET', path:'/billing/invoices/:id/document', handler:'invoiceDocument', permission:'billing.read' },
    // صفحة الفاتورة (التصميم #18): قراءة واحدة للمستند والدفعات والإشعارات والأرصدة وأهلية الأفعال. قرار أحمد 1:40 ص.
    { method:'GET', path:'/billing/invoices/:id/page', handler:'invoicePage', permission:'billing.read' },
    // كشف حساب الأسرة (أحمد 5 ديسمبر، المجموعة 1): شاشة كاملة لكل حركة الأسرة ورصيدها.
    { method:'GET', path:'/billing/families/:id/statement', handler:'familyStatement', permission:'billing.read' },
    { method:'POST', path:'/billing/invoices/:id/notes', handler:'addInvoiceNote', permission:'billing.notes' },
    // «تمت المراجعة» (أحمد 5 ديسمبر، المجموعة 2): مراجعة الفاتورة الصادرة، صلاحية مستقلة عن الفلوس.
    { method:'POST', path:'/billing/invoices/:id/review', handler:'reviewInvoice', permission:'billing.review' },
    { method:'GET', path:'/billing/invoices/:id/credit', handler:'invoiceCredit', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/credit-notes', handler:'createCreditNoteRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/credit-notes/:id/confirm', handler:'confirmCreditNoteRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/credit-notes/:id/cancel', handler:'cancelCreditNoteRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/credit-applications', handler:'applyCreditRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/families/:id/credit', handler:'familyCredit', permission:'billing.recordPayment' },
    // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
    { method:'GET', path:'/billing/ledger/health', handler:'ledgerHealth', permission:'billing.recordPayment' },
    // A05 ledger source switches: owner only (gate L); every change is audited with before/after.
    { method:'GET', path:'/billing/ledger/sources', handler:'ledgerSourcesRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/sources/:code', handler:'setLedgerSourceRoute', permission:'billing.recordPayment' },
    // M2-M4: ledger reports, journal drill-down, period state, close checklist and lock (reopen is owner only with a reason).
    // M5: monthly exchange rate table (owner writes, owner/admin reads).
    { method:'GET', path:'/billing/exchange-rates', handler:'exchangeRatesRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/csv-import/preview', handler:'ledgerCsvPreviewRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/csv-import/apply', handler:'ledgerCsvApplyRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/fx-sources', handler:'fxSourcesRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/fx-sources/enable', handler:'fxSourceEnableRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/fx-sources/test', handler:'fxSourceTestRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/exchange-rates/manual', handler:'manualRateRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/exchange-rates/manual-days', handler:'manualRateDaysRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/exchange-rates', handler:'createExchangeRateRoute', permission:'billing.recordPayment' },
    // M25: audit view (owner only).
    { method:'GET', path:'/billing/ledger/audit', handler:'ledgerAuditRoute', permission:'billing.recordPayment' },
    // M6: account catalog (owner only).
    { method:'GET', path:'/billing/ledger/cash-accounts', handler:'cashAccountsRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/opening-balances', handler:'openingBalancesRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/opening-balances', handler:'setOpeningBalanceRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/reconciliations', handler:'accountReconciliationsRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/reconciliations', handler:'reconcileAccountRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/post-missing-journal', handler:'postMissingJournalRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/fx-conversions', handler:'fxConversionRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/owner-drawings', handler:'ownerDrawingRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/owner-contributions', handler:'ownerContributionRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/transfers', handler:'accountTransferRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/gateway-fees', handler:'gatewayFeeRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/accounts', handler:'ledgerAccountsRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/accounts', handler:'createLedgerAccountRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/ledger/accounts/:id', handler:'updateLedgerAccountRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/reports', handler:'ledgerReportRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/reports/export', handler:'ledgerExportRoute', permission:'export.full' },
    { method:'GET', path:'/billing/ledger/journals/:id', handler:'ledgerJournalRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/periods/:period', handler:'ledgerPeriodStateRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ledger/periods/:period/checklist', handler:'ledgerCloseChecklistRoute', permission:'billing.read' },
    { method:'POST', path:'/billing/ledger/periods/:period/lock', handler:'ledgerPeriodLockRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/payment-requests', handler:'createRequest', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/payment-requests/:id/confirm', handler:'confirmRequest', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/payment-requests/:id/reject', handler:'rejectRequest', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/payment-requests', handler:'listRequests', permission:'billing.read' },
    { method:'GET', path:'/billing/payment-requests/mine', handler:'listMyRequests', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/rejection-reasons', handler:'listRejectionReasons', permission:'settings.manage' },
    { method:'POST', path:'/billing/rejection-reasons', handler:'createRejectionReason', permission:'settings.manage' },
    { method:'PATCH', path:'/billing/rejection-reasons/:code', handler:'patchRejectionReason', permission:'settings.manage' },
    // Finance screens pilot (docs/CLAUDE-CODE-API-REQUESTS.md). Route key is never sufficient: handlers re-check gates + ledgerAuth.
    { method:'GET', path:'/billing/invoice-discount-policy', handler:'invoiceDiscountPolicy', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/invoice-drafts', handler:'createInvoiceDraftRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/invoice-drafts', handler:'listInvoiceDraftsRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/invoice-drafts/:id', handler:'readInvoiceDraftRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/invoice-drafts/:id/revise', handler:'reviseInvoiceDraftRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/invoice-drafts/:id/cancel', handler:'cancelInvoiceDraftRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/invoices/:id/void', handler:'voidInvoiceRoute', permission:'billing.voidInvoice' },
    { method:'POST', path:'/billing/invoices/:id/return-to-draft', handler:'returnToDraftRoute', permission:'billing.voidInvoice' },
    { method:'POST', path:'/billing/invoice-drafts/:id/confirm', handler:'confirmInvoiceDraftRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/expense-categories', handler:'expenseCategoriesRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/expenses', handler:'listExpenseDraftsRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/expenses', handler:'createExpenseRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/expenses/:id', handler:'readExpenseRoute', permission:'billing.recordPayment' },
    { method:'PATCH', path:'/billing/expenses/:id', handler:'reviseExpenseRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/expenses/:id/confirm', handler:'confirmExpenseRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/expenses/:id/cancel', handler:'cancelExpenseRoute', permission:'billing.recordPayment' },
    { method:'POST', path:'/billing/expenses/:id/void', handler:'voidExpenseRoute', permission:'billing.recordPayment' },
    { method:'GET', path:'/billing/ad-spend/accounts', handler:'adSpendAccountsRoute', permission:'adSpend.read' },
    { method:'POST', path:'/billing/ad-spend/accounts', handler:'createManualAdSpendAccountRoute', permission:'adSpend.manage' },
    { method:'POST', path:'/billing/ad-spend/manual', handler:'manualAdSpendRoute', permission:'adSpend.manage' },
    { method:'GET', path:'/billing/payroll', handler:'listPayrollRoute', permission:'payroll.read' },
    { method:'GET', path:'/billing/staff-members', handler:'listStaffMembersRoute', permission:'payroll.read' },
    { method:'GET', path:'/billing/staff-payroll', handler:'listStaffPayrollRoute', permission:'payroll.read' },
    { method:'GET', path:'/billing/staff-payroll/:id', handler:'readStaffPayrollRoute', permission:'payroll.read' },
    { method:'POST', path:'/billing/staff-payroll', handler:'createStaffPayrollRoute', permission:'payroll.manage' },
    { method:'PATCH', path:'/billing/staff-payroll/:id', handler:'reviseStaffPayrollRoute', permission:'payroll.manage' },
    { method:'POST', path:'/billing/staff-payroll/:id/cancel', handler:'cancelStaffPayrollRoute', permission:'payroll.manage' },
    { method:'GET', path:'/billing/payroll/mine', handler:'listOwnPayrollRoute', permission:'payroll.read' },
    { method:'GET', path:'/billing/payroll/categories', handler:'payrollCategoriesRoute', permission:'payroll.manage' },
    { method:'GET', path:'/billing/payroll/:id', handler:'readPayrollRoute', permission:'payroll.read' },
    { method:'POST', path:'/billing/payroll', handler:'createPayrollRoute', permission:'payroll.manage' },
    { method:'PATCH', path:'/billing/payroll/:id', handler:'revisePayrollRoute', permission:'payroll.manage' },
    { method:'POST', path:'/billing/payroll/:id/confirm', handler:'confirmPayrollRoute', permission:'payroll.manage' },
    { method:'POST', path:'/billing/payroll/:id/cancel', handler:'cancelPayrollRoute', permission:'payroll.manage' },
    { method:'POST', path:'/billing/payroll/:id/payments', handler:'payPayrollRoute', permission:'payroll.manage' },
  ],
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  tables:['departments','staff_members','staff_payroll_documents','staff_payroll_history','price_list','invoices','family_name_hides','invoice_lines','payments','payment_posting_deferrals','refund_posting_deferrals','payment_allocations','payment_requests','payment_request_allocations','payment_rejection_reasons','invoice_issuances','refund_approvals','refund_approval_cancellations','refund_cancellations','refund_cancellation_receipts','credit_lot_restores','account_reconciliations','refunds','ledger_accounts','financial_categories','financial_category_history','financial_source_types','period_locks','period_lock_actions','journal_entries','journal_lines','invoice_reviews','invoice_drafts','invoice_draft_lines','invoice_draft_history','invoice_notes','credit_notes','credit_note_history','credit_ledger','payment_reversals','payment_allocation_reversals','payment_reversal_receipts','credit_applications','ad_spend_accounts','ad_spend_account_history','ad_spend_observations','ad_spend_entries','ad_spend_postings','expenses','expense_history','expense_payments','payroll_documents','payroll_history','payroll_payments','invoice_draft_requests','exchange_rates','fx_conversion_rates','fx_source_settings'],
  // الشاتر مشترك: الوحدة بتكتب صفوف النظام في جدول مملوك لوحدة chatter، في نفس ترانزاكشن الإجراء.
  appends:[{table:'entity_messages',append:'chatter.systemMessage'}],
  // proposed by engineer, ChatGPT and Gemini; owners have NOT seen it
  emits:['payment.recorded','invoice.issued','payment.refunded','staff.anonymized','invoice.overdue'],
  handles:{'staff.anonymized':'onStaffAnonymized','family.merged':'onFamilyMerged','family.anonymized':'onFamilyAnonymized','invoice.issued':'onLedgerInvoiceIssued','payment.recorded':'onLedgerPaymentRecorded','payment.refunded':'onLedgerPaymentRefunded','paylink.paid':'onPaylinkPaid'},
};
import { paymentJournalDaily } from './payment-journal-alert';
export const module:ModuleImpl={def,api,handlers:{onStaffAnonymized,onFamilyMerged,onFamilyAnonymized,onLedgerInvoiceIssued,onLedgerPaymentRecorded,onLedgerPaymentRefunded,onPaylinkPaid},daily:{fxRates:fxRatesDaily,paymentJournal:paymentJournalDaily}};
