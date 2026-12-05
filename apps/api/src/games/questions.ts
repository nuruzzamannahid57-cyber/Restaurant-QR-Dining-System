/**
 * The trivia bank. It lives on the server only: a client never receives the
 * answer key, and the engine strips `correctIndex` from every public state.
 *
 * Adding a question is a deploy, not a settings change — that keeps a quiz
 * night from being edited mid-round by whoever holds the admin session.
 */
export interface TriviaQuestion {
  readonly id: string;
  readonly category: string;
  readonly promptEn: string;
  readonly promptBn: string;
  readonly optionsEn: readonly [string, string, string, string];
  readonly optionsBn: readonly [string, string, string, string];
  readonly correctIndex: number;
}

export const TRIVIA_BANK: readonly TriviaQuestion[] = [
  {
    id: 'q-biryani-origin',
    category: 'Food',
    promptEn: 'Which city is the biryani most closely associated with in South Asia?',
    promptBn: 'দক্ষিণ এশিয়ায় বিরিয়ানির সঙ্গে সবচেয়ে বেশি যুক্ত শহর কোনটি?',
    optionsEn: ['Dhaka', 'Karachi', 'Hyderabad', 'Kolkata'],
    optionsBn: ['ঢাকা', 'করাচি', 'হায়দরাবাদ', 'কলকাতা'],
    correctIndex: 2,
  },
  {
    id: 'q-hilsa',
    category: 'Food',
    promptEn: 'Hilsa, the national fish of Bangladesh, is best known for which preparation?',
    promptBn: 'বাংলাদেশের জাতীয় মাছ ইলিশ কোন রান্নার জন্য বিখ্যাত?',
    optionsEn: ['Mustard gravy', 'Coconut curry', 'Deep fry', 'Steamed with lime'],
    optionsBn: ['সরষে gravy', 'নারকেলের ঝোল', 'ডিপ ফ্রাই', 'লেবু দিয়ে ভাপ'],
    correctIndex: 0,
  },
  {
    id: 'q-panta',
    category: 'Culture',
    promptEn: 'Pohela Boishakh is celebrated with which traditional dish?',
    promptBn: 'পহেলা বৈশাখে কোন ঐতিহ্যবাহী খাবার পরিবেশন করা হয়?',
    optionsEn: ['Panta bhat', 'Kacchi biryani', 'Roshogolla', 'Chotpoti'],
    optionsBn: ['পান্তা ভাত', 'কাচ্চি বিরিয়ানি', 'রসগোল্লা', 'চটপটি'],
    correctIndex: 0,
  },
  {
    id: 'q-chili-scoville',
    category: 'Food',
    promptEn: 'What does the Scoville scale measure?',
    promptBn: 'স্কোভিল স্কেল কী পরিমাপ করে?',
    optionsEn: ['Saltiness', 'Chilli heat', 'Sugar content', 'Acidity'],
    optionsBn: ['লবণাক্ততা', 'মরিচের ঝাল', 'চিনির পরিমাণ', 'অম্লতা'],
    correctIndex: 1,
  },
  {
    id: 'q-espresso',
    category: 'Drinks',
    promptEn: 'An espresso is pulled with roughly how much water per 18 g of coffee?',
    promptBn: '১৮ গ্রাম কফিতে একটি এসপ্রেসোতে আনুমানিক কত পানি ব্যবহার হয়?',
    optionsEn: ['About 10 ml', 'About 36 ml', 'About 120 ml', 'About 250 ml'],
    optionsBn: ['প্রায় ১০ মিলি', 'প্রায় ৩৬ মিলি', 'প্রায় ১২০ মিলি', 'প্রায় ২৫০ মিলি'],
    correctIndex: 1,
  },
  {
    id: 'q-rice-water',
    category: 'Kitchen',
    promptEn: 'Which rice is the usual choice for plain boiled rice in Bengali cooking?',
    promptBn: 'বাঙালি রান্নায় সাদা ভাতের জন্য সাধারণত কোন চাল ব্যবহার হয়?',
    optionsEn: ['Basmati', 'Gobindobhog', 'Jasmine', 'Arborio'],
    optionsBn: ['বাসমতি', 'গোবিন্দভোগ', 'জেসমিন', 'আরবোরিও'],
    correctIndex: 1,
  },
  {
    id: 'q-haccp',
    category: 'Kitchen',
    promptEn: 'In food safety, what does HACCP stand for?',
    promptBn: 'খাদ্য নিরাপত্তায় HACCP বলতে কী বোঝায়?',
    optionsEn: [
      'Hazard Analysis Critical Control Point',
      'High Acid Cooked Cold Process',
      'Hygiene And Cleaning Control Plan',
      'Heat And Cold Chain Protocol',
    ],
    optionsBn: [
      'হ্যাজার্ড অ্যানালাইসিস ক্রিটিক্যাল কন্ট্রোল পয়েন্ট',
      'হাই অ্যাসিড কুকড কোল্ড প্রসেস',
      'হাইজিন অ্যান্ড ক্লিনিং কন্ট্রোল প্ল্যান',
      'হিট অ্যান্ড কোল্ড চেইন প্রোটোকল',
    ],
    correctIndex: 0,
  },
  {
    id: 'q-danger-zone',
    category: 'Kitchen',
    promptEn: 'The food-safety "danger zone" for holding food is about…',
    promptBn: 'খাবার রাখার জন্য খাদ্য নিরাপত্তার "বিপদ অঞ্চল" প্রায়…',
    optionsEn: ['-18 °C to 0 °C', '5 °C to 63 °C', '70 °C to 90 °C', '100 °C and above'],
    optionsBn: ['-১৮ °সে থেকে ০ °সে', '৫ °সে থেকে ৬৩ °সে', '৭০ °সে থেকে ৯০ °সে', '১০০ °সে ও বেশি'],
    correctIndex: 1,
  },
  {
    id: 'q-mishti',
    category: 'Food',
    promptEn: 'Mishti doi is set with which sweetener?',
    promptBn: 'মিষ্টি দই কোন মিষ্টি দিয়ে জমানো হয়?',
    optionsEn: ['White sugar', 'Date palm jaggery', 'Honey', 'Molasses'],
    optionsBn: ['সাদা চিনি', 'খেজুর গুড়', 'মধু', 'চিটাগুড়'],
    correctIndex: 1,
  },
  {
    id: 'q-tea',
    category: 'Drinks',
    promptEn: 'Which tea-growing region gives Sylhet its fame?',
    promptBn: 'কোন চা-উৎপাদক অঞ্চল সিলেটকে বিখ্যাত করেছে?',
    optionsEn: ['Dooars', 'Surma valley', 'Nilgiri', 'Darjeeling'],
    optionsBn: ['ডুয়ার্স', 'সুরমা উপত্যকা', 'নীলগিরি', 'দার্জিলিং'],
    correctIndex: 1,
  },
  {
    id: 'q-kosha',
    category: 'Culture',
    promptEn: 'Kosha mangsho is a slow-cooked goat dish from which region?',
    promptBn: 'কষা মাংস কোন অঞ্চলের ধীরে রান্না করা খাসির পদ?',
    optionsEn: ['Bengal', 'Punjab', 'Kerala', 'Sindh'],
    optionsBn: ['বঙ্গ', 'পাঞ্জাব', 'কেরালা', 'সিন্ধু'],
    correctIndex: 0,
  },
  {
    id: 'q-plating',
    category: 'Service',
    promptEn: 'In restaurant service, "mise en place" means…',
    promptBn: 'রেস্তোরাঁর সেবায় "মিজ অঁ প্লাস" মানে…',
    optionsEn: ['Everything in its place', 'Table for two', 'Chef’s choice', 'Open kitchen'],
    optionsBn: ['সবকিছু নিজের জায়গায়', 'দুজনের টেবিল', 'শেফের পছন্দ', 'খোলা কিচেন'],
    correctIndex: 0,
  },
  {
    id: 'q-paella',
    category: 'Food',
    promptEn: 'Paella comes from which country?',
    promptBn: 'পায়েলা কোন দেশের খাবার?',
    optionsEn: ['Italy', 'Spain', 'Portugal', 'Mexico'],
    optionsBn: ['ইতালি', 'স্পেন', 'পর্তুগাল', 'মেক্সিকো'],
    correctIndex: 1,
  },
  {
    id: 'q-saffron',
    category: 'Ingredients',
    promptEn: 'Saffron is the dried part of which flower?',
    promptBn: 'জাফরান কোন ফুলের শুকনো অংশ?',
    optionsEn: ['Rose', 'Crocus', 'Marigold', 'Lotus'],
    optionsBn: ['গোলাপ', 'ক্রোকাস', 'গাঁদা', 'পদ্ম'],
    correctIndex: 1,
  },
];

export function questionById(id: string): TriviaQuestion | undefined {
  return TRIVIA_BANK.find((question) => question.id === id);
}

/** What the engine needs: id + answer key, nothing else. */
export const TRIVIA_ANSWER_KEY = TRIVIA_BANK.map((question) => ({
  id: question.id,
  correctIndex: question.correctIndex,
}));
