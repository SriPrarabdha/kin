/**
 * Vocabulary for the deterministic interpreter. Latin (Hinglish/English) and Devanagari forms.
 * Multi-word phrases are matched longest-first over normalised words.
 */
import { HINDI_NUMBER_WORDS } from '@kin/domain';

export type Tok =
  | { t: 'num'; v: number }
  | { t: 'frac'; v: number }
  | { t: 'adj'; v: number } // sawa (+0.25), paune (-0.25)
  | { t: 'mult'; v: number }
  | { t: 'unit'; v: 'kg' | 'g' | 'l' | 'ml' | 'packet' }
  | { t: 'item'; category: string; brand?: string; variant?: string }
  | { t: 'brand'; brand: string; category: string | null }
  | { t: 'variant'; variant: string; category: string }
  | { t: 'yes' }
  | { t: 'no' }
  | { t: 'cmd'; v: 'remove' | 'undo' | 'repeat' | 'slow' | 'lang_en' | 'lang_hi' | 'save' | 'order' | 'ask_family' | 'reduce' | 'nolimit' | 'need_not' }
  | { t: 'budget_kw' }
  | { t: 'rupee' }
  | { t: 'baje' }
  | { t: 'ampm'; v: 'am' | 'pm' }
  | { t: 'daypart'; v: 'morning' | 'afternoon' | 'evening' | 'night' }
  | { t: 'day'; v: 0 | 1 }
  | { t: 'deadline_kw' }
  | { t: 'sep' }
  | { t: 'store'; v: string }
  | { t: 'store_kw' }
  | { t: 'ordinal'; v: number }
  | { t: 'filler' }
  | { t: 'word'; w: string };

const P: Array<[string[], Tok]> = [];
const add = (forms: string[], tok: Tok) => P.push([forms, tok]);

/* Numbers */
const LATIN_NUM: Record<string, number> = {
  ek: 1, one: 1, do: 2, two: 2, teen: 3, tin: 3, three: 3, char: 4, chaar: 4, chār: 4, four: 4, panch: 5, paanch: 5, panj: 5, five: 5,
  chhe: 6, chhah: 6, chah: 6, che: 6, chheh: 6, chhai: 6, six: 6, saat: 7, sat: 7, seven: 7, aath: 8, ath: 8, eight: 8, nau: 9, nine: 9,
  das: 10, dus: 10, ten: 10, gyarah: 11, gyara: 11, eleven: 11, barah: 12, bara: 12, twelve: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16,
  satrah: 17, atharah: 18, unnis: 19, unnees: 19, bees: 20, bis: 20, twenty: 20, pachees: 25, pachchees: 25, pachis: 25, tees: 30, thirty: 30,
  chalees: 40, chalis: 40, forty: 40, pachaas: 50, pachas: 50, fifty: 50, sattar: 70, assi: 80, nabbe: 90,
};
for (const [w, v] of Object.entries(LATIN_NUM)) add([w], { t: 'num', v });
HINDI_NUMBER_WORDS.forEach((w, v) => v > 0 && add([w], { t: 'num', v }));
add(['पांच'], { t: 'num', v: 5 });
add(['छः', 'छे', 'छै'], { t: 'num', v: 6 });
add(['दों'], { t: 'num', v: 2 });
add(['sau', 'सौ', 'hundred'], { t: 'mult', v: 100 });
add(['hazaar', 'hazar', 'hajar', 'हज़ार', 'हजार', 'thousand'], { t: 'mult', v: 1000 });
add(['aadha', 'adha', 'aadhaa', 'आधा', 'आधी', 'half'], { t: 'frac', v: 0.5 });
add(['dedh', 'derh', 'dhedh', 'डेढ़', 'डेढ', 'one and a half'], { t: 'frac', v: 1.5 });
add(['dhai', 'dhaai', 'ढाई', 'two and a half'], { t: 'frac', v: 2.5 });
add(['sawa', 'savva', 'सवा'], { t: 'adj', v: 0.25 });
add(['paune', 'paun', 'पौने'], { t: 'adj', v: -0.25 });
add(['saade', 'sadhe', 'saadhe', 'साढ़े', 'साढे'], { t: 'adj', v: 0.5 });

/* Units */
add(['kilo', 'kilos', 'kg', 'kgs', 'kilogram', 'kilograms', 'किलो', 'केजी', 'किलोग्राम'], { t: 'unit', v: 'kg' });
add(['gram', 'grams', 'gm', 'gms', 'g', 'ग्राम'], { t: 'unit', v: 'g' });
add(['litre', 'liter', 'litres', 'liters', 'ltr', 'l', 'लीटर', 'लिटर'], { t: 'unit', v: 'l' });
add(['ml', 'millilitre', 'milliliter', 'मिली', 'एमएल', 'मिलीलीटर'], { t: 'unit', v: 'ml' });
add(['packet', 'packets', 'paket', 'pack', 'packs', 'pocket', 'पैकेट', 'पैकेट्स', 'पैक', 'पाकेट', 'पॉकेट'], { t: 'unit', v: 'packet' });

/* Items, longest first is handled by the matcher */
add(['chai patti', 'chai ki patti', 'chaipatti', 'chai pati', 'tea leaves', 'tea leaf', 'चाय पत्ती', 'चायपत्ती', 'चाय की पत्ती', 'चाय पत्ति', 'चाय', 'chai', 'chay', 'tea'], { t: 'item', category: 'tea' });
add(['atta', 'aata', 'aataa', 'ata', 'flour', 'wheat flour', 'gehun ka atta', 'आटा', 'आटे', 'गेहूं का आटा', 'गेहूँ का आटा'], { t: 'item', category: 'atta' });
add(['doodh', 'dudh', 'dood', 'milk', 'दूध', 'दुध'], { t: 'item', category: 'milk' });
add(['cheeni', 'chini', 'shakkar', 'sugar', 'चीनी', 'शक्कर'], { t: 'item', category: 'sugar' });
add(['namak', 'salt', 'नमक'], { t: 'item', category: 'salt' });
add(['arhar dal', 'arhar daal', 'toor dal', 'toor daal', 'tuar dal', 'अरहर दाल', 'तूर दाल', 'तुअर दाल'], { t: 'item', category: 'dal', variant: 'toor' });
add(['dal', 'daal', 'dhal', 'दाल'], { t: 'item', category: 'dal' });
add(['sarson ka tel', 'sarso ka tel', 'mustard oil', 'सरसों का तेल', 'सरसो का तेल', 'सरसों तेल'], { t: 'item', category: 'oil', variant: 'mustard' });
add(['tel', 'oil', 'तेल'], { t: 'item', category: 'oil' });
add(['maggi', 'noodles', 'मैगी', 'नूडल्स'], { t: 'item', category: 'noodles', brand: 'Maggi' });

/* Brands */
add(['tata tea', 'tata chai', 'टाटा टी', 'टाटा चाय', 'टाटा टी प्रीमियम', 'tata tea premium'], { t: 'brand', brand: 'Tata Tea', category: 'tea' });
add(['red label', 'redlabel', 'brooke bond', 'brook bond', 'brooke bond red label', 'रेड लेबल', 'ब्रुक बॉन्ड', 'ब्रूक बांड'], { t: 'brand', brand: 'Red Label', category: 'tea' });
add(['aashirvaad', 'ashirvad', 'ashirwad', 'aashirwad', 'aashirvad', 'aashirvaad atta', 'आशीर्वाद', 'आशिर्वाद'], { t: 'brand', brand: 'Aashirvaad', category: 'atta' });
add(['amul taaza', 'amul taza', 'taaza', 'taza', 'अमूल ताज़ा', 'अमूल ताजा', 'ताज़ा', 'ताजा'], { t: 'brand', brand: 'Amul Taaza', category: 'milk' });
add(['amul gold', 'अमूल गोल्ड'], { t: 'brand', brand: 'Amul Gold', category: 'milk' });
add(['madhur', 'मधुर'], { t: 'brand', brand: 'Madhur', category: 'sugar' });
add(['tata namak', 'tata salt', 'टाटा नमक', 'टाटा साल्ट'], { t: 'brand', brand: 'Tata Salt', category: 'salt' });
add(['tata sampann', 'sampann', 'टाटा संपन्न', 'संपन्न'], { t: 'brand', brand: 'Tata Sampann', category: 'dal' });
add(['fortune', 'फॉर्च्यून', 'फार्च्यून'], { t: 'brand', brand: 'Fortune', category: 'oil' });
add(['tata', 'टाटा'], { t: 'brand', brand: 'Tata', category: null });
// A bare "Amul" is a brand (live catalogues match it to Amul Taaza, Amul Gold, …); speech-to-text often spells it "Aamul".
add(['amul', 'aamul', 'अमूल'], { t: 'brand', brand: 'Amul', category: null });

/* Variants */
add(['toned', 'tond', 'toned milk', 'टोन्ड', 'टोंड'], { t: 'variant', variant: 'toned', category: 'milk' });
add(['full cream', 'fullcream', 'full-cream', 'फुल क्रीम', 'फुलक्रीम'], { t: 'variant', variant: 'full_cream', category: 'milk' });

/* Answers */
add(['haan', 'han', 'haa', 'ha', 'haanji', 'haan ji', 'ji haan', 'ji', 'jee', 'theek hai', 'thik hai', 'theek', 'thik', 'sahi hai', 'sahi', 'chalega', 'chalegi', 'bilkul', 'yes', 'yeah', 'yep', 'ok', 'okay', 'sure', 'wahi', 'vahi', 'same', 'le lo', 'le lijiye', 'हाँ', 'हां', 'हा', 'जी', 'जी हाँ', 'जी हां', 'हाँ जी', 'हां जी', 'ठीक है', 'ठीक', 'सही है', 'सही', 'चलेगा', 'चलेगी', 'बिल्कुल', 'ओके', 'यस', 'वही', 'ले लो', 'ले लीजिए'], { t: 'yes' });
add(['nahi', 'nahin', 'nai', 'na', 'no', 'nope', 'mat', 'नहीं', 'नही', 'ना', 'नो', 'मत'], { t: 'no' });

/* Commands */
add(['nahi chahiye', 'nahin chahiye', 'नहीं चाहिए', 'नही चाहिए'], { t: 'cmd', v: 'need_not' });
add(['pichhla badlav hata do', 'pichla badlav hata do', 'pichhla badlaav hata do', 'pichhla badlav', 'pichla badlav', 'wapas daal do', 'wapas dal do', 'wapas daalo', 'vapas daal do', 'wapas kar do', 'undo', 'पिछला बदलाव हटा दो', 'पिछला बदलाव', 'वापस डाल दो', 'वापस डालो', 'वापस कर दो'], { t: 'cmd', v: 'undo' });
add(['hata do', 'hatao', 'hata dijiye', 'hata dena', 'nikal do', 'nikalo', 'remove', 'delete', 'हटा दो', 'हटाओ', 'हटा दीजिए', 'हटा दीजिये', 'निकाल दो', 'निकालो'], { t: 'cmd', v: 'remove' });
add(['total phir batao', 'total phir se batao', 'phir se batao', 'phir batao', 'fir se batao', 'dobara batao', 'dobara', 'dubara', 'repeat', 'say again', 'again', 'kitna hua', 'फिर से बताओ', 'फिर बताओ', 'दोबारा', 'दुबारा', 'कितना हुआ'], { t: 'cmd', v: 'repeat' });
add(['dheere bolo', 'dhire bolo', 'dheere', 'dhire', 'slowly', 'slower', 'slow', 'धीरे बोलो', 'धीरे बोलिए', 'धीरे'], { t: 'cmd', v: 'slow' });
add(['english mein bolo', 'english me bolo', 'english mein', 'english me', 'angrezi mein', 'in english', 'speak english', 'इंग्लिश में बोलो', 'इंग्लिश में', 'अंग्रेज़ी में', 'अंग्रेजी में'], { t: 'cmd', v: 'lang_en' });
add(['hindi mein bolo', 'hindi me bolo', 'hindi mein', 'hindi me', 'in hindi', 'speak hindi', 'हिंदी में बोलो', 'हिंदी में', 'हिन्दी में'], { t: 'cmd', v: 'lang_hi' });
add(['baad mein karte hain', 'baad me karte hai', 'baad mein karenge', 'baad mein', 'baad me', 'later', 'save it', 'save', 'band karo', 'end', 'बाद में करते हैं', 'बाद में करेंगे', 'बाद में', 'बंद करो'], { t: 'cmd', v: 'save' });
add(['haan order kar do', 'han order kar do', 'order kar do', 'order karo', 'order kar dijiye', 'order de do', 'yes place order', 'yes place the order', 'place order', 'place the order', 'confirm order', 'order confirm karo', 'order confirm kar do', 'हाँ ऑर्डर कर दो', 'हां ऑर्डर कर दो', 'ऑर्डर कर दो', 'ऑर्डर करो', 'ऑर्डर कर दीजिए', 'ऑर्डर कन्फर्म करो', 'आर्डर कर दो', 'ऑडर कर दो'], { t: 'cmd', v: 'order' });
add(['poochho', 'pucho', 'poocho', 'puchho', 'poochh lo', 'puchh lo', 'pooch lo', 'puch lo', 'poochhiye', 'poochh lijiye', 'ask family', 'ask', 'पूछो', 'पूछ लो', 'पूछिए', 'पूछ लीजिए', 'पूछें'], { t: 'cmd', v: 'ask_family' });
add(['kam karo', 'kam kar do', 'kam karein', 'kam kariye', 'ghata do', 'reduce', 'कम करो', 'कम कर दो', 'कम करें', 'कम कीजिए', 'घटा दो'], { t: 'cmd', v: 'reduce' });
add(['koi limit nahi', 'koi limit nahin', 'no limit', 'koi budget nahi', 'jitna bhi ho', 'कोई लिमिट नहीं', 'कोई सीमा नहीं', 'कोई बजट नहीं', 'जितना भी हो'], { t: 'cmd', v: 'nolimit' });

/* Budget and time */
add(['ke andar', 'ke under', 'andar', 'under', 'within', 'se kam', 'tak ka', 'budget', 'max', 'maximum', 'के अंदर', 'अंदर', 'से कम', 'बजट', 'तक का'], { t: 'budget_kw' });
add(['rupaye', 'rupaiye', 'rupay', 'rupees', 'rupee', 'rs', 'inr', '₹', 'रुपये', 'रुपए', 'रुपया', 'रूपये'], { t: 'rupee' });
add(['baje', 'bje', 'bajey', "o'clock", 'oclock', 'बजे'], { t: 'baje' });
add(['pm', 'p.m.', 'evening'], { t: 'ampm', v: 'pm' });
add(['am', 'a.m.', 'morning'], { t: 'ampm', v: 'am' });
add(['subah', 'सुबह'], { t: 'daypart', v: 'morning' });
add(['dopahar', 'dopehar', 'दोपहर'], { t: 'daypart', v: 'afternoon' });
add(['shaam', 'sham', 'शाम'], { t: 'daypart', v: 'evening' });
add(['raat', 'rat', 'रात'], { t: 'daypart', v: 'night' });
add(['aaj', 'aj', 'today', 'आज'], { t: 'day', v: 0 });
add(['kal', 'tomorrow', 'कल'], { t: 'day', v: 1 });
add(['tak', 'by', 'before', 'se pehle', 'तक', 'से पहले'], { t: 'deadline_kw' });

/* Choices */
add(['store', 'dukan', 'dukaan', 'स्टोर', 'दुकान'], { t: 'store_kw' });
add(['pehla', 'pahla', 'pehli', 'pahli', 'pehle wala', 'first', 'पहला', 'पहली', 'पहले वाला'], { t: 'ordinal', v: 1 });
add(['doosra', 'dusra', 'doosri', 'dusri', 'second', 'दूसरा', 'दूसरी', 'दूसरे वाला'], { t: 'ordinal', v: 2 });

/* Separators and fillers */
add(['aur', 'or', 'and', 'plus', 'bhi', 'और', 'भी', 'एवं', ','], { t: 'sep' });
add(['ka', 'ki', 'ke', 'kaa', 'wala', 'wali', 'vala', 'se', 'mein', 'me', 'chahiye', 'lena', 'hai', 'hain', 'please', 'kripya', 'mujhe', 'humein', 'de', 'dena', 'dijiye', 'kar', 'do', 'the', 'a', 'of', 'i', 'want', 'need', 'get', 'me', 'some',
  'का', 'की', 'के', 'वाला', 'वाली', 'से', 'में', 'चाहिए', 'लेना', 'है', 'हैं', 'कृपया', 'मुझे', 'दे', 'देना', 'दीजिए', 'कर', 'दो', 'बस', 'itna', 'hi', 'इतना', 'ही', 'और', 'le', 'loon', 'lo', 'ले', 'लूँ', 'लो', 'mangwa', 'mangwana', 'मंगवा', 'मँगवा', 'मंगवाना', 'मँगवाना'], { t: 'filler' });

export type Phrase = { words: string[]; tok: Tok };
export const PHRASES: Phrase[] = (() => {
  const out: Phrase[] = [];
  for (const [forms, tok] of P) for (const f of forms) out.push({ words: f.split(' '), tok });
  // Longest phrase first; earlier registrations win ties (so 'do' as a number beats 'do' as filler).
  return out.map((p, i) => ({ ...p, i })).sort((a, b) => b.words.length - a.words.length || a.i - b.i);
})();
