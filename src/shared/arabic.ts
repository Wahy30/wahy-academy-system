/** عدد الفواتير بالجمع العربي الصح: 1 فاتورة واحدة، 2 فاتورتين، 3-10 فواتير، 11+ فاتورة (Gemini 83). مشترك بين الواجهة والمساعد (Dot round 10). */
export function invoicesText(n: number): string {
  if (n === 1) return 'فاتورة واحدة';
  if (n === 2) return 'فاتورتين';
  if (n >= 3 && n <= 10) return `${n} فواتير`;
  return `${n} فاتورة`;
}

/** نفس الجمع مع الصفة «متأخرة» (فاتورتين متأخرتين). */
export function overdueInvoicesText(n: number): string {
  return n === 2 ? 'فاتورتين متأخرتين' : `${invoicesText(n)} متأخرة`;
}

/** بانر الفترة المقفولة: تاريخ القيد اتزحزح لأول فترة مفتوحة، وتاريخ الفاتورة نفسه ما اتغيّرش (زي أودو 19). */
export function periodShiftedText(invoiceDate: string, postingDate: string): string {
  return `شهر تاريخ الفاتورة (${invoiceDate}) مقفول في الحسابات، فالقيد اتسجل في أول فترة مفتوحة بتاريخ ${postingDate}. تاريخ الفاتورة نفسه ما اتغيّرش.`;
}
