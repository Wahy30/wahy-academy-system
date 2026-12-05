/**
 * صفوف تصدير CSV لشاشة الفواتير: نفس الصفوف اللي على الشاشة بعد الفلتر، وقايمة واحدة بس.
 * عيب QA 5 ديسمبر: التصدير كان بيجمع صفحة الفواتير + صفحة المسودات (160 صف) وبيتجاهل الفلتر.
 * فلتر «مسودات» بيصدّر صفحة المسودات، وأي فلتر تاني بيصدّر جدول الفواتير المفلتر.
 */
export function exportRowsFor<T>(status: string, invoiceRows: T[], draftWindow: T[]): T[] {
  return status === 'draft' ? draftWindow : invoiceRows;
}

/**
 * حالة الاسم في ملف التصدير بس (قرار المنسق 5 ديسمبر): «named/backfilled» تفصيلة تقنية مش مكانها في الجدول،
 * بس اللي بيصدّر لازم يعرف الاسم جه من لقطة الإصدار ولا مستعاد بعدها.
 */
export function nameStateLabel(state?: string | null): string {
  switch (state) {
    case 'named': return 'اسم مسجل عند الإصدار';
    case 'backfilled': return 'اسم مستعاد بعد الإصدار';
    case 'erased': return 'اسم ممسوح (أسرة محذوفة)';
    case 'unnamed': return 'بدون اسم';
    case 'restricted': return 'محجوب';
    default: return 'غير معروف';
  }
}
