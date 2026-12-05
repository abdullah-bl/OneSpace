// plans/21 §5 (each person's own account, the directory, off in a chat): Arabic keys, spread into
// ar.ts. English is in connectors.en.ts. Screens: SourcesView, ConnectedAccounts, ChatView; and the
// server's own text for these (connectorAuth.*).

export const connectorsAr = {
  // ---- the directory (SourcesView, «موصّل جديد») ----
  "directory.title": "أضف موصّلاً",
  "directory.subtitle": "اختر نوع النظام، ثم اكتب عنوانه. لا يُتاح لأحد حتى تختار لمن هو.",
  "directory.change": "غيّر النوع",

  // ---- who it runs as (SourcesView) ----
  "sources.account.eachReady": "يدخل كل موظف بحسابه في النظام الآخر، فتسري صلاحياته هو هناك. الصلاحيات هنا تضيّقها فقط.",
  "sources.account.eachNotDb": "قاعدة البيانات تعمل بحساب مشترك.",
  "sources.oauth.title": "بيانات الدخول من النظام الآخر",
  "sources.oauth.hint": "سجّل OneSpace تطبيقاً في نظام الدخول، وأضف عنوان العودة هذا:",
  "sources.oauth.authorizeUrl": "عنوان التفويض",
  "sources.oauth.tokenUrl": "عنوان الرمز",
  "sources.oauth.clientId": "معرّف العميل",
  "sources.oauth.clientSecret": "سر العميل",
  "sources.oauth.secretSaved": "(محفوظ؛ اتركه فارغاً للإبقاء عليه)",
  "sources.oauth.clearSecret": "احذف السر المحفوظ",
  "sources.oauth.scopes": "النطاقات",
  "sources.oauth.discover": "اقرأها من الخادم",
  "sources.oauth.discovering": "يقرأ…",
  "sources.oauth.register": "سجّل OneSpace لدى الخادم",
  "sources.oauth.found": "قرأنا بيانات الدخول من الخادم.",
  "sources.oauth.notFound": "لم يعلن الخادم بيانات دخول؛ اكتبها بنفسك.",
  "sources.oauth.needUrl": "اكتب عنوان الخادم أولاً",

  // ---- accounts of a per-person connector (SourcesView) ----
  "sources.accounts": "الحسابات",
  "sources.accountsOf": "حسابات «{name}»",
  "sources.accountsSubtitle": "يعمل هذا الموصّل بحساب كل موظف. يربط كلٌّ حسابه من «حساباتي المربوطة» أو من المحادثة.",
  "sources.count.accounts.zero": "لم يربط أحد حسابه بعد",
  "sources.count.accounts.one": "ربط موظف واحد حسابه",
  "sources.count.accounts.two": "ربط موظفان حسابيهما",
  "sources.count.accounts.few": "ربط {n} موظفين حساباتهم",
  "sources.count.accounts.many": "ربط {n} موظفاً حساباتهم",
  "sources.count.accounts.other": "ربط {n} موظف حساباتهم",
  "sources.myAccount": "حسابك",
  "sources.myAccountHint": "تحتاجه لفحص الموصّل («افحص»).",
  "sources.disconnectAll": "افصل الجميع",
  "sources.disconnectAllConfirm": "يُفصل كل حساب رُبط بـ«{name}»، ويحتاج كل موظف أن يربطه من جديد.",
  "sources.agents": "الوكلاء الأعضاء",
  "sources.agentsHint": "يعمل الوكيل بحسابه هو في النظام الآخر إن ربطته له، وإلا يُرفض طلبه.",
  "sources.noAgents": "لا وكلاء أعضاء بعد.",
  "sources.agentCantUse": "الموصّل غير متاح له",
  "sources.connectAgent": "اربط حساب الوكيل",

  // ---- a person's own accounts ----
  "accounts.title": "حساباتي المربوطة",
  "accounts.subtitle": "أنظمة يستخدمها المساعد بحسابك أنت، فلا يرى ولا يغيّر إلا ما تسمح لك به.",
  "accounts.empty": "لا أنظمة تعمل بحسابك الشخصي حالياً.",
  "accounts.connect": "اربط حسابك",
  "accounts.disconnect": "افصل",
  "accounts.disconnectConfirm": "يُفصل حسابك عن «{name}»، ولا يستخدمه المساعد حتى تربطه من جديد.",
  "accounts.connectedAt": "مربوط منذ {date}",
  "accounts.notConnected": "غير مربوط",
  "accounts.connecting": "يربط حسابك…",
  "accounts.done": "رُبط حسابك بـ«{name}».",
  "accounts.doneAgent": "رُبط حساب الوكيل بـ«{name}».",
  "accounts.failed": "لم يُربط الحساب: {error}",
  "accounts.back": "متابعة",
  "menu.accounts": "حساباتي المربوطة",

  // ---- in a chat ----
  "chat.needsAccount": "يحتاج «{name}» أن تربط حسابك به",
  "composer.connectors": "الموصّلات في هذه المحادثة",
  "composer.connectorOn": "مفعّل هنا",
  "composer.connectorOff": "موقوف هنا",

  // ---- server text (connectorAuth.ts) ----
  "connectorAuth.notFound": "الموصّل غير موجود",
  "connectorAuth.notPerson": "هذا الموصّل يعمل بحساب مشترك، فلا يُربط حساب شخصي به",
  "connectorAuth.notAvailable": "هذا الموصّل غير متاح لك",
  "connectorAuth.notForAgent": "هذا الموصّل غير متاح لهذا الوكيل",
  "connectorAuth.adminOnly": "ربط حساب الوكيل أو فصله لمدير مساحة العمل فقط",
  "connectorAuth.notAgent": "هذا ليس وكيلاً عضواً",
  "connectorAuth.noAddress": "عنوان الخادم غير مضبوط (ONEBASE_URL)، فلا يُعرف عنوان العودة",
  "connectorAuth.expired": "انتهت صلاحية الربط أو استُخدم من قبل؛ ابدأ من جديد",
  "connectorAuth.noLongerPerson": "لم يعد هذا الموصّل يعمل بحساب كل موظف",
  "connectorAuth.refused": "رفض نظام الدخول الطلب ({code})",
  "connectorAuth.unreachable": "تعذّر الوصول إلى نظام الدخول",
  "connectorAuth.badRequest": "طلب غير صالح",
  "connectorAuth.registerFailed": "تعذّر تسجيل OneSpace لدى نظام الدخول",
  "tool.connector_tools": "يعرض أدوات موصّل…",
} as const;
