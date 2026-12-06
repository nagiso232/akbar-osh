// =====================================================================
//  AKBAR OSH — ВСЕ ДАННЫЕ РЕСТОРАНА В ОДНОМ МЕСТЕ
//  Меняйте только этот файл.
//  Источник данных: сайт akbar-osh.netlify.app (адрес, телефон, часы, меню,
//  цены, фото). Всё, что помечено «ОБРАЗЕЦ» или «УТОЧНИТЬ», придумано
//  учениками или выведено из догадки — проверьте у ресторана.
// =====================================================================

module.exports = {
  // ---------- Основное ----------
  name: 'Akbar Osh',
  slogan: {
    ru: 'Плов в чугунном казане',
    uz: 'Cho‘yan qozonda palov',
  },
  // На сайте указан только «Sergeli 2». Сергели — район Ташкента. УТОЧНИТЬ.
  city: { ru: 'Ташкент', uz: 'Toshkent' },
  address: { ru: 'Сергели-2', uz: 'Sergeli 2' },
  phone: '+998 97 950 69 67',
  telegram: 'akbarosh',           // username без @
  instagram: 'akbarosh',          // пусто = не показывать
  mapUrl: '',                     // ссылка на точку в Яндекс/Google Картах — пусто = не показывать
  hours: { ru: 'Ежедневно 7:00–00:00', uz: 'Har kuni 7:00–00:00' },

  // Большое фото на главном экране (файл в public/img). Пусто = рисунок казана.
  heroPhoto: '/img/plov.webp',

  // ---------- Заказы ----------
  currency: { ru: 'сум', uz: 'so‘m' },
  // Способы заказа: 'delivery' — доставка, 'pickup' — с собой, 'table' — к столику (по QR на столе).
  // На сайте ресторана есть «В зале», «С собой» и «На праздник» — про доставку ничего.
  // Поэтому доставка выключена. Если ресторан доставляет — добавьте 'delivery' в начало списка
  // и впишите настоящие условия ниже.
  orderTypes: ['pickup', 'table'],
  deliveryFee: 10000,      // ОБРАЗЕЦ — стоимость доставки, сум (работает, только если включена доставка)
  freeDeliveryFrom: 150000,// ОБРАЗЕЦ — бесплатная доставка от этой суммы (0 = никогда)
  minOrder: 40000,         // ОБРАЗЕЦ — минимальная сумма заказа на доставку
  // УТОЧНИТЬ: способ оплаты на сайте ресторана не указан.
  payment: { ru: 'Оплата при получении заказа', uz: 'To‘lov buyurtmani olganda' },
  // Плов на праздник — на сайте ресторана: «большой казан, детали по телефону».
  partyNote: {
    ru: 'Плов на праздник: приготовим большой казан для семейной встречи или торжества — уточните детали по телефону.',
    uz: 'Bayram uchun palov: oilaviy yig‘in yoki tantana uchun katta qozonda palov tayyorlaymiz — tafsilotlarni telefon orqali kelishing.',
  },

  // Плашка вверху сайта. Пока ресторан сам не принимает заказы через этот сайт,
  // держите её включённой — чтобы гости не думали, что их заказ ушёл в ресторан.
  // Когда ресторан начнёт работать с панелью — поставьте false.
  showSampleNotice: false,
  notice: {
    ru: '⚠ Демо-проект учеников Unione International School для Akbar Osh. Заказы с этого сайта пока не передаются в ресторан — чтобы заказать, позвоните по телефону.',
    uz: '⚠ Unione International School o‘quvchilarining Akbar Osh uchun demo-loyihasi. Bu saytdagi buyurtmalar hozircha restoranga yuborilmaydi — buyurtma uchun telefon qiling.',
  },

  // ---------- Безопасность ----------
  // PIN для панели ресторана (/admin). Задайте переменную окружения ADMIN_PIN
  // (минимум 6 символов). Если не задана — при первом запуске сервер сам создаст
  // случайный 8-значный PIN и сохранит его в файл admin-pin.txt.
  // Не вписывайте PIN прямо сюда, если выкладываете код на GitHub.
  adminPin: process.env.ADMIN_PIN || '',

  // Через сколько дней стирать имя, телефон, адрес и комментарий
  // в выполненных и отменённых заказах (состав и сумма остаются для статистики).
  keepPersonalDataDays: 90,

  // ---------- Уведомления в Telegram (по желанию) ----------
  // Если задать переменные окружения TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID,
  // каждый новый заказ будет приходить сообщением в Telegram. См. README.
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',

  // ---------- Меню при первом запуске ----------
  // Загружается в базу данных один раз (если файла akbar-osh.db ещё нет).
  // Потом меню удобнее менять в панели ресторана (/admin → «Меню»).
  // Меню, цены, описания и фото — с сайта akbar-osh.netlify.app.
  categories: [
    { id: 'osh',    ru: 'Плов',     uz: 'Palov' },
    { id: 'snacks', ru: 'Закуски',  uz: 'Yeguliklar' },
    { id: 'soups',  ru: 'Супы',     uz: 'Sho‘rvalar' },
    { id: 'grill',  ru: 'Гриль',    uz: 'Gril' },
    { id: 'drinks', ru: 'Напитки',  uz: 'Ichimliklar' },
  ],
  seedMenu: [
    { category: 'osh', emoji: '🍚', price: 45000, photo: '/img/plov_tashkent.webp',
      ru: ['Ташкентский плов', 'Девзира, баранина, жёлтая морковь, нут и зира.'],
      uz: ['Toshkent palovi', 'Devzira guruchi, qo‘y go‘shti, sariq sabzi, no‘xat va zira.'] },
    { category: 'osh', emoji: '🍛', price: 65000, photo: '/img/plov_chaykhana.webp',
      ru: ['Чайханский плов', 'С казы, перепелиными яйцами и крупными кусочками мяса.'],
      uz: ['Choyxona palovi', 'Qazi, bedana tuxumi va yirik go‘sht bo‘laklari bilan.'] },
    { category: 'osh', emoji: '🍗', price: 38000, photo: '/img/plov_chicken.webp',
      ru: ['Плов с курицей', 'Более лёгкий вариант с курицей, морковью и рисом.'],
      uz: ['Tovuqli palov', 'Tovuq go‘shti, sabzi va guruch bilan yengilroq palov.'] },
    { category: 'osh', emoji: '🥕', price: 30000, photo: '/img/plov_vegetarian.webp',
      ru: ['Постный плов', 'Рис, морковь, нут, изюм и ароматные специи.'],
      uz: ['Go‘shtsiz palov', 'Guruch, sabzi, no‘xat, mayiz va xushbo‘y ziravorlar.'] },
    { category: 'snacks', emoji: '🥗', price: 12000, photo: '/img/achichuk.webp',
      ru: ['Ачичук', 'Тонкие дольки помидора с луком и зеленью.'],
      uz: ['Achchiq-chuchuk', 'Pomidor, piyoz va ko‘katlardan tayyorlangan salat.'] },
    { category: 'snacks', emoji: '🥟', price: 14000, photo: '/img/samsa_lamb.webp',
      ru: ['Самса с бараниной', 'Слоёное тесто и сочная мясная начинка.'],
      uz: ['Qo‘y go‘shtli somsa', 'Qatlama xamir va shirali go‘shtli nachinka.'] },
    { category: 'snacks', emoji: '🥟', price: 40000, photo: '/img/manti.webp',
      ru: ['Манты', 'Нежное тесто, мясо и лук, приготовленные на пару.'],
      uz: ['Manti', 'Bug‘da pishirilgan yupqa xamir, go‘sht va piyoz.'] },
    { category: 'soups', emoji: '🍲', price: 40000, photo: '/img/shurpa.webp',
      ru: ['Шурпа', 'Наваристый бульон с мясом и крупными овощами.'],
      uz: ['Sho‘rva', 'Go‘sht va yirik sabzavotlar solingan to‘yimli sho‘rva.'] },
    { category: 'soups', emoji: '🍜', price: 35000, photo: '/img/lagman.webp',
      ru: ['Лагман', 'Тянутая лапша, мясо и овощи в густом бульоне.'],
      uz: ['Lag‘mon', 'Cho‘zma lag‘mon, go‘sht va sabzavotli quyuq qayla.'] },
    { category: 'grill', emoji: '🍢', price: 28000, photo: '/img/shashlik_lamb.webp',
      ru: ['Шашлык из баранины', 'На углях, с луком и лепёшкой. Цена за шампур.'],
      uz: ['Qo‘y go‘shtidan shashlik', 'Ko‘mirda pishiriladi, piyoz va non bilan. Bir six narxi.'] },
    { category: 'grill', emoji: '🍢', price: 25000, photo: '/img/lula_kebab.webp',
      ru: ['Люля-кебаб', 'Рубленая баранина со специями, жаренная на шампуре.'],
      uz: ['Lula-kabob', 'Ziravorlar qo‘shilgan qiymalangan qo‘y go‘shti.'] },
    { category: 'grill', emoji: '🥘', price: 60000, photo: '/img/kazan_kebab.webp',
      ru: ['Казан-кабоб', 'Обжаренное мясо с картофелем, луком и зеленью.'],
      uz: ['Qozon kabob', 'Qovurilgan go‘sht, kartoshka, piyoz va ko‘katlar.'] },
    { category: 'drinks', emoji: '🍵', price: 10000, photo: '/img/green_tea.webp',
      ru: ['Зелёный чай', 'Чайник и пиалы. Отлично подходит к плову.'],
      uz: ['Ko‘k choy', 'Choynak va piyolalarda. Palov bilan juda mos.'] },
    { category: 'drinks', emoji: '🧃', price: 12000, photo: '/img/compote.webp',
      ru: ['Компот', 'Домашний напиток из сухофруктов.'],
      uz: ['Kompot', 'Quritilgan mevalardan tayyorlangan uy kompoti.'] },
  ],

  // ---------- Подпись ----------
  madeBy: {
    ru: 'Сделано в подарок учениками Unione International School',
    uz: 'Unione International School o‘quvchilari tomonidan sovg‘a sifatida yaratildi',
  },
};
