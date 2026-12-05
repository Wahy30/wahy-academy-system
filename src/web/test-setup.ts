// إعداد مشترك لاختبارات الواجهة: jsdom مفيهوش matchMedia، وأي مكوّن بيقرأه بيكسر الاختبار كله.
// بنحط بديل بسيط بيرجّع matches=false (شاشة كبيرة) وأي مستمع بيتسجّل من غير ما يشتغل.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;
}
