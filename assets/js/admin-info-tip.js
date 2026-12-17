(function (global) {
  let counter = 0;
  let openTip = null;

  function place(tip) {
    const margin = 8;
    const button = tip.button.getBoundingClientRect();
    // Never wider than 90vw (CSS also caps it); JS clamp keeps the
    // fixed-position body inside the viewport on narrow screens.
    tip.body.style.maxWidth = `${Math.min(352, window.innerWidth * 0.9)}px`;
    const body = tip.body.getBoundingClientRect();
    const left = Math.max(margin, Math.min(button.left, window.innerWidth - body.width - margin));
    const below = button.bottom + 6;
    const above = button.top - body.height - 6;
    const fitsBelow = below + body.height <= window.innerHeight - margin;
    const top = fitsBelow ? below
      : above >= margin ? above
        : Math.max(margin, window.innerHeight - body.height - margin);
    tip.body.style.left = `${left}px`;
    tip.body.style.top = `${top}px`;
    // A transformed or contained ancestor makes fixed positioning relative to it; correct the offset.
    const actual = tip.body.getBoundingClientRect();
    if (Math.abs(actual.left - left) > 1 || Math.abs(actual.top - top) > 1) {
      tip.body.style.left = `${left + left - actual.left}px`;
      tip.body.style.top = `${top + top - actual.top}px`;
    }
  }

  function setOpen(tip, open) {
    if (open) {
      if (openTip && openTip !== tip) setOpen(openTip, false);
      tip.body.hidden = false;
      // The top layer keeps the tip from being clipped by the scrolling dialog.
      if (tip.body.popover === 'manual') { try { tip.body.showPopover(); } catch { /* already open */ } }
      tip.button.setAttribute('aria-expanded', 'true');
      place(tip);
      openTip = tip;
    } else {
      if (tip.body.popover === 'manual') { try { tip.body.hidePopover(); } catch { /* already closed */ } }
      tip.body.hidden = true;
      tip.button.setAttribute('aria-expanded', 'false');
      if (openTip === tip) openTip = null;
    }
  }

  // Hover and focus show the text; a tap or click pins it open (touch has no hover).
  // The single shared help component: call it through AdminUI.help.
  function create(text, label = '說明') {
    counter += 1;
    const wrapper = document.createElement('span');
    wrapper.className = 'info-tip';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'info-tip-button';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', `info-tip-${counter}`);
    button.setAttribute('aria-describedby', `info-tip-${counter}`);
    const glyph = document.createElement('span');
    glyph.className = 'info-tip-glyph';
    glyph.setAttribute('aria-hidden', 'true');
    glyph.textContent = 'i';
    button.append(glyph);
    const body = document.createElement('span');
    body.id = `info-tip-${counter}`;
    body.className = 'info-tip-body';
    body.setAttribute('role', 'tooltip');
    body.hidden = true;
    if ('popover' in body) body.popover = 'manual';
    body.textContent = text;
    wrapper.append(button, body);
    const tip = { button, body, pinned: false };

    wrapper.addEventListener('mouseenter', () => setOpen(tip, true));
    wrapper.addEventListener('mouseleave', () => { if (!tip.pinned) setOpen(tip, false); });
    button.addEventListener('focus', () => setOpen(tip, true));
    button.addEventListener('blur', () => { if (!tip.pinned) setOpen(tip, false); });
    button.addEventListener('click', event => {
      // preventDefault also stops a surrounding <summary> from toggling
      // when the i sits in a disclosure heading.
      event.preventDefault();
      event.stopPropagation();
      tip.pinned = body.hidden || !tip.pinned;
      setOpen(tip, tip.pinned);
    });
    button.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || body.hidden) return;
      event.stopPropagation();
      tip.pinned = false;
      setOpen(tip, false);
    });
    tip.close = () => { tip.pinned = false; setOpen(tip, false); };
    wrapper.tip = tip;
    return wrapper;
  }

  function closeAll() {
    if (openTip) openTip.close();
  }

  // The heading a note belongs to: explicit target, previous heading
  // sibling, the aria-labelledby heading of the enclosing
  // section/details/dialog (covers notes inside a disclosure body or a
  // dialog form, whose previous sibling is not a heading), else the
  // last heading before the note inside that container.
  function findTarget(note) {
    const selector = note.dataset.infoTarget;
    if (selector) {
      const explicit = document.querySelector(selector);
      if (explicit) return explicit;
    }
    for (let node = note.previousElementSibling; node; node = node.previousElementSibling) {
      if (node.matches('h2, h3, h4, legend')) return node;
    }
    // Walk outward: a form inside a dialog resolves to the dialog
    // title. Heading search is limited to bounded containers
    // (details/dialog/fieldset); a whole tab-panel section would
    // otherwise steal notes that belong inline (e.g. the records
    // next-step row) for an unrelated earlier heading.
    for (let container = note.parentElement; container; container = container.parentElement) {
      if (!container.matches('details, dialog, section, fieldset, form')) continue;
      const labelledBy = container.getAttribute('aria-labelledby');
      if (labelledBy) {
        const heading = document.getElementById(labelledBy.split(/\s+/)[0]);
        if (heading && heading.matches('h2, h3, h4, legend')) return heading;
      }
      if (container.matches('details, dialog, fieldset')) {
        const headings = [...container.querySelectorAll('h2, h3, h4, legend')]
          .filter(heading => heading.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING);
        if (headings.length) return headings[headings.length - 1];
      }
    }
    return null;
  }

  // <p data-info-note> becomes an i button on the same row as its
  // heading instead of a paragraph (or a lone i) in the body copy.
  function enhance(root = document) {
    root.querySelectorAll('[data-info-note]').forEach(note => {
      const text = note.textContent.trim();
      if (!text) return;
      const target = findTarget(note);
      const headingText = target
        ? [...target.childNodes].filter(node => !(node.classList && node.classList.contains('info-tip')))
          .map(node => node.textContent).join('').trim().replace(/\s+/g, ' ')
        : '';
      const label = note.dataset.infoLabel || (headingText ? `${headingText}說明` : '說明');
      const tip = create(text, label);
      if (target) {
        target.append(tip);
        note.remove();
      } else {
        note.replaceWith(tip);
      }
    });
  }

  document.addEventListener('click', event => {
    if (openTip && !event.target.closest('.info-tip')) closeAll();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && openTip) {
      event.preventDefault();
      event.stopPropagation();
      closeAll();
    }
  }, true);
  window.addEventListener('scroll', () => { if (openTip && !openTip.pinned) closeAll(); }, true);
  window.addEventListener('resize', closeAll);

  global.AdminInfoTip = { create, enhance, closeAll };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => enhance());
  else enhance();
})(window);
