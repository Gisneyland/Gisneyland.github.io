// Global shell bootstrap (#109 工作包7 結構拆分): language menu and
// language initialisation on every page, staff session indicator via
// staff-session.js, and questionnaire bootstrap only when /hiva/ loaded
// questionnaire.js. Language state lives in page-language.js.
document.addEventListener('DOMContentLoaded', function() {
  // Preserve the original order: questionnaire fields initialise before
  // the staff indicator and language selection (contact rows are built
  // in the default language, then translated by setPageLanguage).
  if (document.getElementById('questionnaire-form') && window.Questionnaire) {
    window.Questionnaire.initFields();
  }
  const staffSessionReady = window.StaffSession.init();

  // Materialize JS 已移除（#109 工作包5，181KB）：全站只用到 Tooltip
  // （.tooltipped 只剩未被 include 的 fab.html）與 FormSelect（只剩
  // site-editor 的頁面切換 select，其原生樣式在 site-editor.css）。
  // 問卷與語言 select 本來就排除在 FormSelect 外、走原生控制項。

  const languageButton = document.getElementById('language-button');
  const languageMenu = document.getElementById('language-menu');
  if (languageButton && languageMenu) {
    languageButton.addEventListener('click', () => {
      const isOpen = !languageMenu.hidden;
      languageMenu.hidden = isOpen;
      languageButton.setAttribute('aria-expanded', String(!isOpen));
    });
    document.addEventListener('click', event => {
      if (!languageMenu.contains(event.target) && !languageButton.contains(event.target)) {
        languageMenu.hidden = true;
        languageButton.setAttribute('aria-expanded', 'false');
      }
    });
  }
  document.querySelectorAll('.language-option').forEach(option => {
    option.addEventListener('click', () => {
      const value = option.dataset.language;
      const langSelect = document.getElementById('language-select');
      if (langSelect) {
        langSelect.value = value;
        langSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
      if (languageMenu) {
        languageMenu.hidden = true;
      }
      if (languageButton) {
        languageButton.setAttribute('aria-expanded', 'false');
      }
    });
  });

  // 語言初始化
  const langSelect = document.getElementById("language-select");
  const browserLanguage = (navigator.language || navigator.userLanguage || 'zh-TW').split('-')[0].toLowerCase();
  const languageAliases = {
    zh: 'zh-TW', en: 'en', id: 'id', th: 'th', vi: 'vi', my: 'my', tl: 'tl', km: 'km', bn: 'bn'
  };
  const browserDefaultLanguage = languageAliases[browserLanguage] || 'zh-TW';
  const savedLanguage = localStorage.getItem('site-language');
  const defaultLanguage = localeOrder.includes(savedLanguage)
    ? savedLanguage
    : browserDefaultLanguage;
  if (langSelect) {
    langSelect.value = defaultLanguage;
    langSelect.addEventListener('change', event => {
      window.PageLanguage.set(event.target.value);
    });
  }
  window.PageLanguage.set(defaultLanguage);

  const questionnaireForm = document.getElementById('questionnaire-form');
  if (questionnaireForm && window.Questionnaire) {
    window.Questionnaire.init(questionnaireForm, staffSessionReady);
  }
});
