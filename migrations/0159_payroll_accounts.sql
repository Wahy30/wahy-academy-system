-- مرتبات الموظفين v2 §S7: الحسابات الناقصة اللي المالك وافق عليها 5 ديسمبر (3 بس).
-- salary_expense العام مرفوض: مصروف الرواتب يروح teacher_pay للمدرسين وadmin_pay للإدارة وباقي الموظفين.
-- الجزاءات تروح other_income، فمفيش حساب جزاءات.
INSERT INTO ledger_accounts(id,code,label,account_type,active,created_at,created_by,updated_at,number,is_cash_type) VALUES
('la_employee_advance','employee_advance','سلف العاملين','asset',1,'2026-12-05T12:10:00.000Z','system:migration_0159','2026-12-05T12:10:00.000Z','1060',0),
('la_insurance_payable','insurance_payable','تأمينات مستحقة','liability',1,'2026-12-05T12:10:00.000Z','system:migration_0159','2026-12-05T12:10:00.000Z','2050',0),
('la_employer_insurance_expense','employer_insurance_expense','حصة صاحب العمل من التأمينات','expense',1,'2026-12-05T12:10:00.000Z','system:migration_0159','2026-12-05T12:10:00.000Z','5140',0);
