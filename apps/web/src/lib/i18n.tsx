'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { brand } from '@/lib/brand';

export type Locale = 'en' | 'bn';

/**
 * A dictionary, not a library.
 *
 * The UI is genuinely bilingual — the API already speaks both languages — so the
 * shell does too. Keys are flat and grouped by screen; `i18n.test.ts` asserts that
 * every English key has a Bangla twin, which is the only way a translation drift
 * stays visible in CI instead of in the dining room.
 */
export const dictionary = {
  'app.name': { en: brand.name, bn: brand.nameBn },
  'app.tagline': {
    en: 'Scan, order, eat. No app, no queue.',
    bn: 'স্ক্যান করুন, অর্ডার করুন, খান। অ্যাপ নেই, লাইন নেই।',
  },
  'common.loading': { en: 'Loading…', bn: 'লোড হচ্ছে…' },
  'common.retry': { en: 'Try again', bn: 'আবার চেষ্টা করুন' },
  'common.close': { en: 'Close', bn: 'বন্ধ করুন' },
  'common.cancel': { en: 'Cancel', bn: 'বাতিল' },
  'common.offline': {
    en: 'You are offline. Your cart is safe — we will send it when you are back.',
    bn: 'আপনি অফলাইনে আছেন। আপনার কার্ট নিরাপদ — সংযোগ ফিরলেই পাঠিয়ে দেব।',
  },
  'table.verified': { en: 'Verified table', bn: 'যাচাই করা টেবিল' },
  'table.number': { en: 'Table', bn: 'টেবিল' },
  'table.notSeated': { en: 'This table is not seated yet.', bn: 'এই টেবিলে এখনো কেউ বসেননি।' },
  'table.askSeat': { en: 'I am seated here', bn: 'আমি এখানে বসেছি' },
  'table.seatRequested': {
    en: 'A waiter is on the way to confirm your table.',
    bn: 'আপনার টেবিল নিশ্চিত করতে একজন ওয়েটার আসছেন।',
  },
  'pin.title': { en: 'Enter your seating PIN', bn: 'সিটিং পিন লিখুন' },
  'pin.help': {
    en: 'The waiter shows a six-digit code when they seat you.',
    bn: 'ওয়েটার আপনাকে বসানোর সময় ছয় সংখ্যার কোড দেখাবেন।',
  },
  'pin.submit': { en: 'Start ordering', bn: 'অর্ডার শুরু করুন' },
  'menu.title': { en: 'Menu', bn: 'মেনু' },
  'menu.search': { en: 'Search dishes', bn: 'খাবার খুঁজুন' },
  'menu.empty': { en: 'Nothing matches that.', bn: 'এর সাথে কিছু মেলেনি।' },
  'menu.unavailable': { en: 'Unavailable now', bn: 'এখন পাওয়া যাচ্ছে না' },
  'menu.add': { en: 'Add', bn: 'যোগ করুন' },
  'menu.spicy': { en: 'Spice level', bn: 'ঝালের মাত্রা' },
  'menu.addOns': { en: 'Add-ons', bn: 'অতিরিক্ত' },
  'menu.veg': { en: 'Vegetarian', bn: 'নিরামিষ' },
  'menu.minutes': { en: 'min', bn: 'মিনিট' },
  'cart.title': { en: 'Your cart', bn: 'আপনার কার্ট' },
  'cart.empty': { en: 'Your cart is empty.', bn: 'কার্ট খালি।' },
  'cart.subtotal': { en: 'Subtotal', bn: 'সাবটোটাল' },
  'cart.note': { en: 'Note for the kitchen', bn: 'রান্নাঘরের জন্য নোট' },
  'cart.place': { en: 'Send to kitchen', bn: 'রান্নাঘরে পাঠান' },
  'cart.queued': {
    en: 'Saved on this phone. We will send it as soon as you are online.',
    bn: 'ফোনে সংরক্ষিত। অনলাইনে এলে সাথে সাথে পাঠিয়ে দেব।',
  },
  'orders.title': { en: 'Your orders', bn: 'আপনার অর্ডার' },
  'orders.empty': { en: 'No orders yet.', bn: 'এখনো কোনো অর্ডার নেই।' },
  'orders.status.PLACED': { en: 'Sent to the kitchen', bn: 'রান্নাঘরে পাঠানো হয়েছে' },
  'orders.status.ACCEPTED': { en: 'Accepted', bn: 'গৃহীত' },
  'orders.status.COOKING': { en: 'Cooking', bn: 'রান্না হচ্ছে' },
  'orders.status.READY': { en: 'Ready', bn: 'প্রস্তুত' },
  'orders.status.SERVED': { en: 'Served', bn: 'পরিবেশিত' },
  'orders.status.CANCELLED': { en: 'Cancelled', bn: 'বাতিল' },
  'orders.readyIn': { en: 'Ready in about', bn: 'প্রস্তুত হবে প্রায়' },
  'orders.waiter': { en: 'Call a waiter', bn: 'ওয়েটার ডাকুন' },
  'orders.waiterSent': { en: 'A waiter is coming.', bn: 'একজন ওয়েটার আসছেন।' },
  'bill.title': { en: 'Bill', bn: 'বিল' },
  'bill.vat': { en: 'VAT', bn: 'ভ্যাট' },
  'bill.service': { en: 'Service charge', bn: 'সার্ভিস চার্জ' },
  'bill.discount': { en: 'Discount', bn: 'ডিসকাউন্ট' },
  'bill.total': { en: 'Total', bn: 'মোট' },
  'bill.request': { en: 'Ask for the bill', bn: 'বিল চাই' },
  'bill.requested': { en: 'The cashier has your bill.', bn: 'ক্যাশিয়ার আপনার বিল পেয়েছেন।' },
  'bill.prize': { en: 'Prize code', bn: 'পুরস্কার কোড' },
  'bill.applyPrize': { en: 'Apply prize', bn: 'পুরস্কার প্রয়োগ করুন' },
  'pay.title': { en: 'Pay', bn: 'পেমেন্ট' },
  'pay.cash': { en: 'Cash at the till', bn: 'ক্যাশে নগদ' },
  'pay.online': { en: 'Pay online', bn: 'অনলাইনে দিন' },
  'pay.atTable': { en: 'You are paying at', bn: 'আপনি পেমেন্ট করছেন' },
  'pay.confirmTable': {
    en: 'Check the restaurant name and table number before paying.',
    bn: 'পেমেন্টের আগে রেস্টুরেন্টের নাম ও টেবিল নম্বর মিলিয়ে নিন।',
  },
  'review.title': { en: 'How was it?', bn: 'কেমন লাগল?' },
  'review.comment': { en: 'Anything else?', bn: 'আর কিছু বলার আছে?' },
  'review.submit': { en: 'Send review', bn: 'রিভিউ পাঠান' },
  'review.thanks': {
    en: 'Thank you — your review is moderated before it shows.',
    bn: 'ধন্যবাদ — রিভিউ যাচাইয়ের পর দেখা যাবে।',
  },
  'nav.menu': { en: 'Menu', bn: 'মেনু' },
  'nav.orders': { en: 'Orders', bn: 'অর্ডার' },
  'nav.games': { en: 'Games', bn: 'খেলা' },
  'nav.bill': { en: 'Bill', bn: 'বিল' },
  'games.title': { en: 'Play with the next table', bn: 'পাশের টেবিলের সাথে খেলুন' },
  'games.create': { en: 'Open a room', bn: 'রুম খুলুন' },
  'games.join': { en: 'Join', bn: 'যোগ দিন' },
  'games.waiting': { en: 'Waiting for a challenger…', bn: 'প্রতিদ্বন্দ্বীর অপেক্ষায়…' },
  'games.yourTurn': { en: 'Your turn', bn: 'আপনার পালা' },
  'games.theirTurn': { en: 'Their turn', bn: 'ওদের পালা' },
  'games.won': { en: 'You won!', bn: 'আপনি জিতেছেন!' },
  'games.lost': { en: 'They won — rematch?', bn: 'ওরা জিতেছে — আবার খেলবেন?' },
  'staff.login': { en: 'Staff sign in', bn: 'স্টাফ সাইন ইন' },
  'staff.email': { en: 'Email', bn: 'ইমেইল' },
  'staff.password': { en: 'Password', bn: 'পাসওয়ার্ড' },
  'staff.totp': { en: 'Authenticator code', bn: 'অথেন্টিকেটর কোড' },
  'staff.signIn': { en: 'Sign in', bn: 'সাইন ইন' },
  'kitchen.title': { en: 'Kitchen', bn: 'রান্নাঘর' },
  'kitchen.new': { en: 'New', bn: 'নতুন' },
  'kitchen.cooking': { en: 'Cooking', bn: 'রান্না হচ্ছে' },
  'kitchen.ready': { en: 'Ready to serve', bn: 'পরিবেশনের জন্য প্রস্তুত' },
  'waiter.title': { en: 'Floor', bn: 'ফ্লোর' },
  'waiter.calls': { en: 'Calls', bn: 'কল' },
  'waiter.seating': { en: 'Seating requests', bn: 'সিটিং অনুরোধ' },
  'cashier.title': { en: 'Cashier', bn: 'ক্যাশিয়ার' },
  'cashier.free': { en: 'Free', bn: 'খালি' },
  'cashier.occupied': { en: 'Occupied', bn: 'বসা আছে' },
  'cashier.billRequested': { en: 'Bill requested', bn: 'বিল চাওয়া হয়েছে' },
  'cashier.booked': { en: 'Booked', bn: 'বুকড' },
  'cashier.confirmCash': { en: 'Confirm cash', bn: 'নগদ নিশ্চিত করুন' },
  'admin.title': { en: 'Admin', bn: 'অ্যাডমিন' },
  'menu.photo': { en: 'Photo', bn: 'ছবি' },
  'admin.photo': { en: 'Upload', bn: 'ছবি দিন' },
  'admin.menu': { en: 'Menu', bn: 'মেনু' },
  'admin.analytics': { en: 'Analytics', bn: 'বিশ্লেষণ' },
  'admin.users': { en: 'Users', bn: 'ব্যবহারকারী' },
  'admin.settings': { en: 'Settings', bn: 'সেটিংস' },
  'admin.reviews': { en: 'Reviews', bn: 'রিভিউ' },
  'admin.today': { en: 'Today', bn: 'আজ' },
  'admin.revenue': { en: 'Revenue', bn: 'আয়' },
  'admin.orders': { en: 'Orders', bn: 'অর্ডার' },
  'admin.prizeBudget': { en: 'Prize budget used', bn: 'পুরস্কার বাজেট ব্যবহৃত' },
  'a11y.skip': { en: 'Skip to content', bn: 'মূল অংশে যান' },
  'a11y.language': { en: 'Change language', bn: 'ভাষা পরিবর্তন করুন' },
} as const;

export type TranslationKey = keyof typeof dictionary;

interface I18nValue {
  readonly locale: Locale;
  readonly setLocale: (locale: Locale) => void;
  readonly t: (key: TranslationKey) => string;
  /** Picks the Bangla or English half of a bilingual API field. */
  readonly pick: (en: string, bn: string | null | undefined) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({
  initialLocale = 'en',
  children,
}: {
  initialLocale?: Locale;
  children: ReactNode;
}): ReactNode {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  useEffect(() => {
    document.documentElement.lang = locale === 'bn' ? 'bn' : 'en';
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    // A cookie, not localStorage: the server can render the right language on the
    // first paint instead of flashing English at a Bangla-speaking guest.
    document.cookie = `locale=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }, []);

  const value = useMemo<I18nValue>(
    () => ({
      locale,
      setLocale,
      t: (key) => dictionary[key][locale],
      pick: (en, bn) => (locale === 'bn' ? (bn && bn.trim().length > 0 ? bn : en) : en),
    }),
    [locale, setLocale],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside <I18nProvider>');
  return value;
}
