// Page language + Google Translate fallback (#109 工作包7 結構拆分).
// Owns the selected/requested language state; other modules read it only
// through window.PageLanguage.selected instead of a shared mutable global.
// Depends on i18n.js globals (localeOrder, i18n, loadLocale, setLanguage),
// so it must load after i18n.js and before main.js.
(function (global) {
  'use strict';
  let selectedPageLanguage = 'zh-TW';
  let requestedPageLanguage = 'zh-TW';
  let googleMachineTranslationActive = false;
let googleTranslateLoad = null;
let googleTranslateFailedAt = 0;
function ensureGoogleTranslate() {
  if (window.google?.translate?.TranslateElement) return Promise.resolve(true);
  if (googleTranslateLoad) return googleTranslateLoad;
  if (Date.now() - googleTranslateFailedAt < 30000) return Promise.resolve(false);
  googleTranslateLoad = new Promise(resolve => {
    const script = document.createElement('script');
    script.src = 'https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit';
    script.addEventListener('load', () => {
      if (!window.google?.translate?.TranslateElement) {
        googleTranslateLoad = null;
        googleTranslateFailedAt = Date.now();
        resolve(false);
        return;
      }
      resolve(true);
    }, { once: true });
    script.addEventListener('error', () => {
      script.remove();
      googleTranslateLoad = null;
      googleTranslateFailedAt = Date.now();
      resolve(false);
    }, { once: true });
    document.head.append(script);
  });
  return googleTranslateLoad;
}

function googleTranslateElementInit() {
  new google.translate.TranslateElement(
    {
      pageLanguage: 'zh-TW',
      includedLanguages: 'id,th,vi,my,tl,km,bn,en,zh-TW',
      layout: google.translate.TranslateElement.InlineLayout.SIMPLE
    },
    'google_translate_element'
  );
  window.setTimeout(() => applyGoogleTranslation(selectedPageLanguage), 0);
}

function setPageLanguage(language) {
  if (!i18n[language]) {
    // The page already renders in zh-TW, so keep it until the locale file arrives.
    requestedPageLanguage = language;
    loadLocale(language).then(loaded => {
      if (requestedPageLanguage !== language) return;
      if (loaded) setPageLanguage(language);
      else if (language !== 'zh-TW') setPageLanguage('zh-TW');
    });
    return;
  }
  requestedPageLanguage = language;
  selectedPageLanguage = language;
  localStorage.setItem('site-language', language);
  syncGoogleTranslationCookie(language);
  document.dispatchEvent(new CustomEvent('site-language-change', { detail: { language } }));
  const languageSelect = document.getElementById('language-select');
  if (languageSelect && languageSelect.value !== language) {
    languageSelect.value = language;
  }
  const label = document.getElementById('language-button-label');
  const languageLabelMap = {
    'zh-TW': '台灣華文',
    en: 'English',
    id: 'Bahasa Indonesia',
    th: 'ไทย',
    vi: 'Tiếng Việt',
    my: 'မြန်မာ',
    tl: 'Filipino',
    km: 'ភាសាខ្មែរ',
    bn: 'বাংলা'
  };
  if (label) {
    label.textContent = languageLabelMap[language] || '台灣華文';
  }
  setLanguage(language);
  const noticeParagraph = document.querySelector('[data-i18n="notice_paragraph"]');
  if (noticeParagraph) {
    noticeParagraph.textContent = noticeParagraph.textContent.replace(/\s*Taiwan AIDS Organization\s*$/, '');
  }
  const organizationName = document.getElementById('notice-org-name');
  if (organizationName) {
    organizationName.textContent = language === 'zh-TW'
      ? '財團法人台灣紅絲帶基金會'
      : 'Taiwan AIDS Organization';
  }
  document.documentElement.lang = language;
  applyGoogleTranslation(language);
}

function syncGoogleTranslationCookie(language) {
  const googleCookie = document.cookie.match(/(?:^|;\s*)googtrans=\/([^/;]+)\/[^;]*/);
  const sourceLanguage = googleCookie?.[1] || 'zh-CN';

  if (language === 'zh-TW') {
    document.cookie = 'googtrans=; Max-Age=0; path=/; SameSite=Lax';
    return;
  }

  document.cookie = `googtrans=/${sourceLanguage}/${language}; path=/; SameSite=Lax`;
}

function applyGoogleTranslation(language, attempts = 20, menuOpened = false) {
  if (language !== selectedPageLanguage) return;

  const frames = Array.from(document.querySelectorAll('iframe'));
  const frameDocument = frame => {
    try {
      return frame.contentDocument;
    } catch {
      return null;
    }
  };
  const isFrameVisible = frame => {
    if (!frame) return false;
    const rect = frame.getBoundingClientRect();
    const style = window.getComputedStyle(frame);
    return style.display !== 'none'
      && style.visibility !== 'hidden'
      && rect.width > 0
      && rect.height > 0;
  };
  const isTranslationApplied = () => ['translated-ltr', 'translated-rtl'].some(className =>
    document.documentElement.classList.contains(className)
    || document.body.classList.contains(className)
  );
  const translatedToolbar = frames
    .map(frameDocument)
    .find(frame => frame?.body?.innerText.includes('顯示原文'));

  if (language === 'zh-TW') {
    const showOriginalButton = Array.from(translatedToolbar?.querySelectorAll('button') || [])
      .find(button => button.textContent.includes('顯示原文'));
    if (showOriginalButton) {
      showOriginalButton.click();
      googleMachineTranslationActive = false;
    } else if (googleMachineTranslationActive && attempts > 0) {
      window.setTimeout(() => applyGoogleTranslation(language, attempts - 1), 250);
    }
    return;
  }

  const googleLanguageNames = {
    id: '印尼文', bn: '孟加拉文', en: '英文', th: '泰文',
    km: '高棉文', tl: '菲律賓文', vi: '越南文', my: '緬甸文'
  };
  const targetLanguageName = googleLanguageNames[language];
  if (!targetLanguageName) return;
  if (!window.google?.translate?.TranslateElement) {
    // First non-zh-TW selection loads the widget; its init callback
    // re-applies the selected language once ready.
    ensureGoogleTranslate();
    return;
  }

  const menuFrame = frames.find(frame => {
    const body = frameDocument(frame)?.body;
    return isFrameVisible(frame) && body?.innerText.includes(targetLanguageName);
  });
  const languageLink = Array.from(frameDocument(menuFrame)?.querySelectorAll('a') || [])
    .find(link => link.textContent.includes(targetLanguageName));

  if (languageLink) {
    languageLink.click();
    window.setTimeout(() => {
      if (language !== selectedPageLanguage) return;
      if (isTranslationApplied()) {
        googleMachineTranslationActive = true;
        return;
      }
      googleMachineTranslationActive = false;
      if (attempts > 0) applyGoogleTranslation(language, attempts - 1);
    }, 750);
    return;
  }

  const menuButton = document.querySelector('#google_translate_element a[aria-haspopup="true"]');
  if (menuButton && !menuOpened) {
    menuButton.click();
    menuOpened = true;
  }
  if (attempts > 0) {
    window.setTimeout(() => applyGoogleTranslation(language, attempts - 1, menuOpened), 250);
  }
}

  global.googleTranslateElementInit = googleTranslateElementInit;
  global.PageLanguage = Object.freeze({
    get selected() { return selectedPageLanguage; },
    set: setPageLanguage
  });
})(globalThis);
