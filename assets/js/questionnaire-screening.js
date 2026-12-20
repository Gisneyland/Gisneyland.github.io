// Screening interpretation + photo capture for the questionnaire
// (#109 工作包7 結構拆分). Loaded only on /hiva/. Owns the kit picker
// and photo state; the questionnaire core accesses them through
// window.QuestionnaireScreening getters, never as shared globals.
(function (global) {
  'use strict';
  const screeningPhotos = new Map();
  const screeningPhotoJobs = new Map();
  const screeningPhotoErrors = new Set();
  let screeningKitPicker;
function initializeScreeningInterpretation(resetReferralAddressPicker, resetReferralContacts) {
  const picker = document.getElementById('screening-kit-picker');
  if (!picker) return;
  screeningKitPicker = window.ScreeningKits.mount(picker, { client: window.questionnaireSupabase, showPaymentLinks: true });
  picker.querySelectorAll('[data-photo-kind]').forEach(field => {
    screeningKitPicker.getPanel(field.dataset.photoKind).append(field);
  });
  const referralField = document.getElementById('hiv-positive-referral');
  const referralInputs = referralField
    ? Array.from(referralField.querySelectorAll('input, textarea, select'))
      .filter(input => !input.closest('.hiv-contact-methods'))
    : [];
  const updatePositiveReferral = () => {
    const showReferral = screeningKitPicker.getResult('hiv') === 'positive';
    const wasVisible = referralField && !referralField.hidden;
    if (referralField) {
      referralField.hidden = !showReferral;
      referralField.disabled = !showReferral;
    }
    if (!showReferral && wasVisible) {
      referralInputs.forEach(input => {
        input.value = '';
      });
      resetReferralAddressPicker?.();
      resetReferralContacts?.();
    }
  };

  picker.addEventListener('change', updatePositiveReferral);
  updatePositiveReferral();

  const form = document.getElementById('questionnaire-form');
  form?.addEventListener('reset', () => {
    window.setTimeout(() => {
      screeningKitPicker.reset();
      updatePositiveReferral();
    }, 0);
  });
}

function initializeScreeningPhotos() {
  const form = document.getElementById('questionnaire-form');
  const fields = Array.from(document.querySelectorAll('.screening-photo-field'));
  if (!form || !fields.length) return;

  const setStatus = (field, message) => {
    const status = field.querySelector('[data-photo-status]');
    status.textContent = message;
    status.hidden = !message;
  };
  const clearPhoto = field => {
    const kind = field.dataset.photoKind;
    screeningPhotoJobs.delete(kind);
    screeningPhotoErrors.delete(kind);
    const entry = screeningPhotos.get(kind);
    if (entry) URL.revokeObjectURL(entry.url);
    screeningPhotos.delete(kind);
    field.querySelector('[data-photo-input]').value = '';
    field.querySelector('[data-photo-preview]').hidden = true;
    field.querySelector('[data-photo-image]').removeAttribute('src');
    setStatus(field, '');
  };
  const syncVisibility = () => {
    fields.forEach(field => {
      const isVisible = screeningKitPicker.getResult(field.dataset.photoKind) === 'positive';
      field.hidden = !isVisible;
      if (!isVisible) clearPhoto(field);
    });
  };

  fields.forEach(field => {
    const input = field.querySelector('[data-photo-input]');
    field.querySelector('[data-photo-pick]').addEventListener('click', () => input.click());
    field.querySelector('[data-photo-clear]').addEventListener('click', () => clearPhoto(field));
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      clearPhoto(field);
      const kind = field.dataset.photoKind;
      const job = {};
      screeningPhotoJobs.set(kind, job);
      field.querySelector('[data-photo-preview]').hidden = false;
      field.querySelector('[data-photo-image]').hidden = true;
      setStatus(field, '正在壓縮照片至 500 KB 以下…');
      try {
        const blob = await window.ScreeningPhoto.compress(file);
        if (screeningPhotoJobs.get(kind) !== job) return;
        const url = URL.createObjectURL(blob);
        screeningPhotos.set(kind, { blob, url });
        field.querySelector('[data-photo-image]').src = url;
        field.querySelector('[data-photo-image]').hidden = false;
        field.querySelector('[data-photo-preview]').hidden = false;
        setStatus(field, `照片已壓縮：${Math.ceil(blob.size / 1000)} KB（上限 500 KB）。`);
      } catch (error) {
        if (screeningPhotoJobs.get(kind) !== job) return;
        screeningPhotoErrors.add(kind);
        setStatus(field, error.message || '無法處理這張照片，請改選另一張。');
      } finally {
        if (screeningPhotoJobs.get(kind) === job) {
          screeningPhotoJobs.delete(kind);
          input.value = '';
        }
      }
    });
  });

  document.getElementById('screening-kit-picker').addEventListener('change', syncVisibility);
  form.addEventListener('reset', () => {
    fields.forEach(clearPhoto);
    window.setTimeout(() => {
      syncVisibility();
    }, 0);
  });
  syncVisibility();
}

  global.QuestionnaireScreening = Object.freeze({
    initInterpretation: initializeScreeningInterpretation,
    initPhotos: initializeScreeningPhotos,
    get kitPicker() { return screeningKitPicker; },
    photos: screeningPhotos,
    photoJobs: screeningPhotoJobs,
    photoErrors: screeningPhotoErrors
  });
})(globalThis);
