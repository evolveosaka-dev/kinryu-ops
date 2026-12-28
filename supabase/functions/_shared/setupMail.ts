// Mail 「通知をオンにしてください」 in the language of the reader (send-notifications action "setup").
const TEXT: Record<string, { subject: string; hello: string; why: string; steps: string; help: string; end: string }> = {
  "ja": {
    "subject": "アプリの通知をオンにしてください（2分で終わります）",
    "hello": "{name}さん",
    "why": "お疲れさまです。金龍ラーメン専用アプリの通知が、まだオンになっていません。\nオンにすると、代わりの人の募集、シフトの変更、急ぎの連絡がすぐに届きます。",
    "steps": "1. この下のリンクを、iPhoneはSafari、AndroidはChromeで開く\n   {url}\n2. 画面の案内のとおりに「ホーム画面に追加する」\n3. ホーム画面にできたアイコンからアプリを開く（もう一度ログインが必要なことがあります）\n4. 「通知をオンにする」を押して「許可」\n5. テスト通知が届いたら完了です",
    "help": "iPhoneはiOS 16.4以上が必要です。うまくいかないときは、勤務のときに管理者に聞いてください。",
    "end": "このお知らせは、通知がオンになっていない人にだけ、2回まで送ります。"
  },
  "en": {
    "subject": "Please turn on app notifications (takes 2 minutes)",
    "hello": "Hello {name},",
    "why": "Notifications of the 金龍ラーメン専用アプリ are not on yet for you.\nWith notifications you get cover requests, shift changes and urgent messages right away.",
    "steps": "1. Open this link in Safari (iPhone) or Chrome (Android)\n   {url}\n2. Follow the guide on the screen: \"Add to home screen\"\n3. Open the app from the new icon on your home screen (you may need to log in again)\n4. Tap \"Turn on notifications\", then \"Allow\"\n5. When the test notification arrives, you are done",
    "help": "iPhone needs iOS 16.4 or later. If it does not work, please ask a manager at your next shift.",
    "end": "This mail goes only to people without notifications, two times at most."
  },
  "vi": {
    "subject": "Vui lòng bật thông báo của app (mất khoảng 2 phút)",
    "hello": "Chào {name},",
    "why": "Bạn chưa bật thông báo của app 金龍ラーメン専用アプリ.\nKhi bật, bạn sẽ nhận ngay tin tìm người làm thay, thay đổi ca và các tin gấp.",
    "steps": "1. Mở link này bằng Safari (iPhone) hoặc Chrome (Android)\n   {url}\n2. Làm theo hướng dẫn trên màn hình: \"Thêm vào màn hình chính\"\n3. Mở app từ biểu tượng mới trên màn hình chính (có thể phải đăng nhập lại)\n4. Bấm \"Bật thông báo\", rồi chọn \"Cho phép\"\n5. Nhận được thông báo thử là xong",
    "help": "iPhone cần iOS 16.4 trở lên. Nếu không làm được, hãy hỏi quản lý khi vào ca.",
    "end": "Mail này chỉ gửi cho người chưa bật thông báo, nhiều nhất 2 lần."
  },
  "ne": {
    "subject": "कृपया एपको सूचना खोल्नुहोस् (२ मिनेट लाग्छ)",
    "hello": "नमस्ते {name},",
    "why": "तपाईंको 金龍ラーメン専用アプリ को सूचना अझै खुला छैन।\nसूचना खोलेपछि सट्टामा काम गर्ने मान्छेको खोजी, सिफ्ट परिवर्तन र जरुरी खबर तुरुन्त आउँछ।",
    "steps": "1. यो लिङ्क iPhone मा Safari, Android मा Chrome बाट खोल्नुहोस्\n   {url}\n2. स्क्रिनको निर्देशन अनुसार होम स्क्रिनमा थप्नुहोस्\n3. होम स्क्रिनको नयाँ आइकनबाट एप खोल्नुहोस् (फेरि लगइन गर्नुपर्न सक्छ)\n4. सूचना खोल्ने बटन थिचेर अनुमति दिनुहोस्\n5. परीक्षण सूचना आएपछि सकियो",
    "help": "iPhone मा iOS 16.4 वा नयाँ चाहिन्छ। नभएमा अर्को सिफ्टमा व्यवस्थापकलाई सोध्नुहोस्।",
    "end": "यो मेल सूचना नखोलेका मानिसलाई मात्र, बढीमा २ पटक पठाइन्छ।"
  },
  "si": {
    "subject": "කරුණාකර යෙදුමේ දැනුම්දීම් සක්‍රිය කරන්න (මිනිත්තු 2යි)",
    "hello": "ආයුබෝවන් {name},",
    "why": "ඔබේ 金龍ラーメン専用アプリ දැනුම්දීම් තවම සක්‍රිය කර නැත.\nසක්‍රිය කළ විට ආදේශකයින් සෙවීම, මාරු වෙනස්වීම් සහ හදිසි පණිවිඩ වහාම ලැබේ.",
    "steps": "1. මෙම සබැඳිය iPhone හි Safari, Android හි Chrome වලින් විවෘත කරන්න\n   {url}\n2. තිරයේ උපදෙස් අනුව මුල් තිරයට එක් කරන්න\n3. මුල් තිරයේ නව අයිකනයෙන් යෙදුම විවෘත කරන්න (නැවත ලොග් වීමට සිදු විය හැක)\n4. දැනුම්දීම් සක්‍රිය කරන බොත්තම ඔබා අවසර දෙන්න\n5. පරීක්ෂණ දැනුම්දීම ලැබුණු විට අවසන්",
    "help": "iPhone සඳහා iOS 16.4 හෝ ඊට පසු අවශ්‍යයි. නොහැකි නම් ඊළඟ මාරුවේදී කළමනාකරුගෙන් අසන්න.",
    "end": "මෙම තැපෑල දැනුම්දීම් සක්‍රිය නොකළ අයට පමණක්, උපරිම 2 වතාවක් යවනු ලැබේ."
  },
  "my": {
    "subject": "အက်ပ် အသိပေးချက်ကို ဖွင့်ပေးပါ (၂ မိနစ်သာ ကြာသည်)",
    "hello": "မင်္ဂလာပါ {name},",
    "why": "သင်၏ 金龍ラーメン専用アプリ အသိပေးချက် မဖွင့်ရသေးပါ။\nဖွင့်ထားလျှင် အစားထိုးသူ ရှာဖွေခြင်း၊ အဆိုင်းပြောင်းလဲမှုနှင့် အရေးပေါ် အကြောင်းကြားချက်များ ချက်ချင်း ရောက်မည်။",
    "steps": "1. ဤလင့်ခ်ကို iPhone တွင် Safari၊ Android တွင် Chrome ဖြင့် ဖွင့်ပါ\n   {url}\n2. မျက်နှာပြင်ပေါ်ရှိ လမ်းညွှန်အတိုင်း ပင်မမျက်နှာပြင်သို့ ထည့်ပါ\n3. ပင်မမျက်နှာပြင်ရှိ အိုင်ကွန်အသစ်မှ အက်ပ်ကို ဖွင့်ပါ (ထပ်မံ လော့ဂ်အင် ဝင်ရနိုင်သည်)\n4. အသိပေးချက် ဖွင့်ရန် ခလုတ်ကို နှိပ်ပြီး ခွင့်ပြုပါ\n5. စမ်းသပ် အသိပေးချက် ရောက်လျှင် ပြီးပါပြီ",
    "help": "iPhone တွင် iOS 16.4 သို့မဟုတ် နောက်ပိုင်း လိုအပ်သည်။ မရပါက နောက်အဆိုင်းတွင် မန်နေဂျာကို မေးပါ။",
    "end": "ဤမေးလ်ကို အသိပေးချက် မဖွင့်ရသေးသူများထံသာ အများဆုံး ၂ ကြိမ် ပို့ပါသည်။"
  }
}

const VIDEO: Record<string, string> = {
  "ja": "動画（約45秒）",
  "en": "Video (about 45 seconds)",
  "vi": "Video hướng dẫn (khoảng 45 giây)",
  "ne": "भिडियो (करिब ४५ सेकेन्ड)",
  "si": "වීඩියෝව (තත්පර 45ක් පමණ)",
  "my": "ဗီဒီယို (၄၅ စက္ကန့်ခန့်)"
}

export const SETUP_LOCALES = Object.keys(TEXT)

export function setupMail(locale: string, name: string, url: string): { subject: string; text: string } {
  const t = TEXT[locale] ?? TEXT.ja!
  const base = url.split('#')[0]
  const video = `▶ ${VIDEO[locale] ?? VIDEO.ja}\n   iPhone: ${base}guide/iphone.mp4\n   Android: ${base}guide/android.mp4`
  return { subject: t.subject, text: [t.hello.replace('{name}', name), t.why, t.steps.replace('{url}', url), video, t.help, `${t.end}\n―\n金龍ラーメン専用アプリ`].join('\n\n') }
}
