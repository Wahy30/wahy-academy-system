// قرار أحمد 4 Dec 2026: عقد جسم الخطأ = { code, reason?, field?, message }، و`message` = نص السبب العربي من مصدر واحد
// (src/shared/reason-text.ts). التفصيل الإنجليزي اللي بيتبعت لـApiError بيتسجل في السجل (logRejected) ومبيظهرش للمستخدم.
import { expect } from 'vitest';
import { REASON_TEXT } from '../../src/shared/reason-text';

export function expectErrorBody(j: unknown, code: string, detail?: string, reason?: string) {
  const e = (j as { error: { code: string; message: string; reason?: string } }).error;
  expect(e.code).toBe(code);
  if (reason !== undefined) expect(e.reason).toBe(reason);
  if (e.reason !== undefined) {
    // الرسالة العربية المفصّلة اللي المسار بيبعتها (اسم الموظف/اسم المصدر) بقت هي اللي تظهر،
    // والقاموس العام بقى احتياطي للرسائل الإنجليزية الداخلية بس (app.ts، QA 5 ديسمبر).
    if (detail !== undefined && /[\u0600-\u06FF]/.test(detail)) expect(e.message).toBe(detail);
    else {
      expect(e.message).toBe(REASON_TEXT[e.reason as keyof typeof REASON_TEXT]);
      if (detail !== undefined) expect(e.message).not.toBe(detail);
    }
  } else if (detail !== undefined) {
    expect(e.message).toBe(detail);
  }
  return e;
}

/** التفصيل التقني القديم لازم يبقى في السجل مش على الشاشة: الجسم بيحمل نص السبب العربي، مش التفصيل الإنجليزي. */
export function expectTechnicalDetailHidden(j: unknown, detail: string) {
  const e = (j as { error: { message: string; reason?: string } }).error;
  expect(e.message).not.toBe(detail);
  if (e.reason !== undefined) expect(e.message).toBe(REASON_TEXT[e.reason as keyof typeof REASON_TEXT]);
  return e;
}
