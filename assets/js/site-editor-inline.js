(function (global) {
  'use strict';
  const SOURCE_TYPES = new Set(['table', 'code', 'math', 'music', 'mermaid', 'markdown']);
  const MEDIA_TYPES = new Set(['image', 'audio', 'video', 'logo']);
  const VISUAL_TYPES = new Set(['button', 'icon', 'logo', 'image']);
  const STYLES = ['p', 'h1', 'h2', 'h3', 'blockquote', 'ul', 'ol'];
  const TYPES = [
    ['paragraph', 'notes', '文字'], ['card', 'view_agenda', '卡片'],
    ['image', 'image', '圖片'], ['audio', 'audiotrack', '音訊'], ['video', 'videocam', '影片'],
    ['button', 'smart_button', '按鈕'], ['icon', 'emoji_symbols', '圖示／符號'], ['logo', 'branding_watermark', '標誌圖片'],
    ['table', 'table_chart', '表格'], ['code', 'code', '程式碼'], ['math', 'functions', '數學'],
    ['music', 'music_note', '樂譜'], ['mermaid', 'account_tree', '流程圖'], ['markdown', 'description', 'Markdown']
  ];
  function create({ baseline, getDraft, mutate, active, notify = () => {}, uploadMedia }) {
    const doc = global.document;
    const root = baseline.nodes.get(baseline.root)?.element || baseline.root?.element || baseline.root;
    let running = false, flushing = false, composing = false, selected = null, range = null;
    let ui, toolbar, tools, menu, hold, drag, suppressClick = false;
    let dialogs;
    const records = new Map(), cleanups = [], listeners = [];
    const enabled = () => running && active();
    const rich = () => global.SiteEditorRich;
    function listen(element, name, handler, options) {
      element.addEventListener(name, handler, options);
      listeners.push(() => element.removeEventListener(name, handler, options));
    }
    function element(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    }
    function button(parent, icon, label, action) {
      const node = element('button');
      node.type = 'button'; node.title = label; node.setAttribute('aria-label', label);
      const glyph = element('span', 'material-icons', icon); glyph.setAttribute('aria-hidden', 'true');
      node.append(glyph); node.addEventListener('click', () => { if (enabled()) action(); });
      parent.append(node); return node;
    }
    function position(node, rect, below = false) {
      if (!node || !rect) return;
      // visualViewport excludes the on-screen keyboard on mobile browsers.
      const viewport = global.visualViewport;
      const leftEdge = viewport?.offsetLeft || 0;
      const topEdge = viewport?.offsetTop || 0;
      const viewportWidth = viewport?.width || global.innerWidth;
      const viewportHeight = viewport?.height || global.innerHeight;
      const width = Math.min(node.offsetWidth || 320, Math.max(0, viewportWidth - 16));
      const height = Math.min(node.offsetHeight || 44, Math.max(0, viewportHeight - 16));
      node.style.maxWidth = 'calc(100vw - 16px)';
      node.style.left = `${Math.max(leftEdge + 8, Math.min(rect.left, leftEdge + viewportWidth - width - 8))}px`;
      // Keep the floating panel clear of the fixed bottom nav and virtual keyboard.
      const navHeight = document.querySelector('.bottom-nav')?.offsetHeight || 0;
      const desiredTop = below ? rect.bottom + 8 : rect.top - height - 8;
      node.style.top = `${Math.max(topEdge + 8, Math.min(desiredTop, topEdge + viewportHeight - navHeight - height - 8))}px`;
    }
    function floating(node) {
      node.style.position = 'fixed'; node.style.zIndex = '10060'; node.hidden = true;
      return node;
    }
    function isVisible(node) {
      return node?.isConnected && !node.closest('[hidden],[data-site-editor-deleted]');
    }
    function component(target) {
      if (!target || !root?.contains(target)) return null;
      const added = target.closest('[data-site-editor-block]');
      if (added && root.contains(added)) {
        const block = getDraft().blocks.find(item => item.id === added.dataset.siteEditorBlock);
        if (block) return { id: block.id, element: added, parent: block.parent, added: true, movable: true, deletable: true };
      }
      let current = target.nodeType === 1 ? target : target.parentElement;
      while (current && root.contains(current)) {
        for (const [id, item] of baseline.nodes) {
          if (item.element === current && (baseline.components?.has(id)
            || /^(MAIN|SECTION|DIV|ARTICLE|P|H[1-6]|BLOCKQUOTE|UL|OL|LI|FIGURE|IMG|AUDIO|VIDEO|PRE|TABLE)$/.test(current.tagName))) {
            return { ...item, id, added: false };
          }
        }
        current = current.parentElement;
      }
      return null;
    }
    function selectedNow() {
      if (!selected) return null;
      if (!selected.added) {
        const item = baseline.nodes.get(selected.id);
        return item && isVisible(item.element) ? { ...item, id: selected.id, added: false } : null;
      }
      const node = Array.from(root.querySelectorAll('[data-site-editor-block]'))
        .find(item => item.dataset.siteEditorBlock === selected.id);
      return node ? component(node) : null;
    }
    function select(item) {
      selected?.element.classList.remove('site-editor-selected');
      selected = item;
      if (!item) { if (tools) tools.hidden = true; return; }
      item.element.classList.add('site-editor-selected');
      tools.hidden = false; position(tools, item.element.getBoundingClientRect(), true);
      for (const node of tools.querySelectorAll('[data-move]')) node.disabled = !item.movable || !item.parent;
      tools.querySelector('[data-delete]').disabled = !item.deletable || !item.parent;
      const block = item.added && getDraft().blocks.find(value => value.id === item.id);
      tools.querySelector('[data-source]').hidden = !block || !SOURCE_TYPES.has(block.type);
      tools.querySelector('[data-media]').hidden = !block || !MEDIA_TYPES.has(block.type);
      tools.querySelector('[data-properties]').hidden = item.added ? !block || !VISUAL_TYPES.has(block.type) : !baseline.components?.has(item.id);
    }
    function recordFor(node) {
      if (!node) return null;
      const target = node.nodeType === 1 ? node : node.parentElement;
      return Array.from(records.values()).find(record => record.element === target || record.element.contains(target)) || null;
    }
    function snapshot(record) {
      const text = record.element.innerText === undefined ? record.element.textContent : record.element.innerText;
      const value = { text: text.replace(/\r\n?/g, '\n') };
      if (record.field !== 'title' && rich()?.readRuns) {
        value.rich = rich().readRuns(record.element);
        value.text = value.rich.map(run => run.text).join('');
      }
      if (record.style) value.style = record.style;
      if (record.layout) value.layout = record.layout;
      return value;
    }
    function flush() {
      if (flushing) return true;
      if (composing) { notify('請先完成輸入法選字，再儲存。'); return false; }
      const changes = [];
      for (const record of records.values()) {
        if (!record.dirty) continue;
        let value;
        try { value = snapshot(record); }
        catch (error) { notify(error.message || '文字格式無法儲存。'); return false; }
        if (value.text.length > (record.field === 'title' ? 300 : 12000)) {
          notify('文字過長，請縮短後再儲存。'); return false;
        }
        changes.push({ record, value });
      }
      const source = dialogs?.getSourceDraft()?.dirty ? { ...dialogs.getSourceDraft() } : null;
      if (source?.body.length > 12000) { notify('內容過長。'); return false; }
      if (!changes.length && !source) return true;
      if (!active()) return false;
      const apply = draft => {
        if (source) {
          const block = draft.blocks.find(item => item.id === source.id);
          if (block) {
            block.body = source.body;
            if (block.type === 'code') block.language = source.language;
          }
        }
        for (const { record, value } of changes) {
          if (record.block) {
            const block = draft.blocks.find(item => item.id === record.block);
            if (!block) continue;
            block[record.field] = value.text;
            if (record.field === 'body') {
              if (value.rich) block.rich = value.rich;
              if (value.style) block.style = value.style;
              if (value.layout) block.layout = value.layout;
            }
          } else {
            draft.patches[record.id] = { ...draft.patches[record.id], ...value };
          }
        }
      };
      try {
        const candidate = JSON.parse(JSON.stringify(getDraft()));
        apply(candidate); global.SiteEditorModel.normalize(candidate);
      } catch (error) { notify(error.message || '內容無法儲存。'); return false; }
      const selectedId = selected?.id;
      const restoreDirty = () => {
        for (const { record } of changes) {
          record.dirty = true;
          const current = records.get(record.id); if (current) current.dirty = true;
        }
        if (source) {
          if (dialogs.getSourceDraft()?.id === source.id) dialogs.getSourceDraft().dirty = true;
          else dialogs.setSourceDraft({ ...source, dirty: true });
        }
      };
      flushing = true;
      try {
        for (const { record } of changes) record.dirty = false;
        if (source) dialogs.getSourceDraft().dirty = false;
        if (mutate(() => apply(getDraft())) === false) { restoreDirty(); return false; }
      } catch (error) {
        restoreDirty(); notify(error.message || '內容無法儲存。'); return false;
      } finally { flushing = false; }
      if (selectedId && enabled()) reselect(selectedId);
      return true;
    }
    function commit(action) {
      if (!enabled() || !flush()) return false;
      try { return mutate(() => action(getDraft())) !== false; }
      catch (error) { notify(error.message || '修改無法套用。'); return false; }
    }
    function editable(node, key, details, ownedNode) {
      if (records.has(key) || node.closest('[hidden],[data-site-editor-deleted]')) return;
      const attrs = ['contenteditable', 'role', 'aria-label', 'aria-multiline', 'tabindex', 'spellcheck'];
      const previous = attrs.map(name => [name, node.getAttribute(name)]);
      const hadClass = node.classList.contains('site-editor-editable');
      node.classList.add('site-editor-editable');
      node.setAttribute('contenteditable', 'true'); node.setAttribute('role', 'textbox');
      node.setAttribute('aria-label', details.field === 'title' ? '編輯標題' : '編輯文字');
      node.setAttribute('aria-multiline', 'true'); node.setAttribute('tabindex', '0');
      node.setAttribute('spellcheck', 'true');
      records.set(key, { ...details, id: key, element: node, dirty: false });
      cleanups.push(() => {
        if (ownedNode) {
          if (node.parentNode) node.replaceWith(ownedNode);
        } else {
          for (const [name, value] of previous) {
            if (value === null) node.removeAttribute(name); else node.setAttribute(name, value);
          }
          if (!hadClass) node.classList.remove('site-editor-editable');
        }
      });
    }
    function wrap() {
      const rendered = new Map(Array.from(root.querySelectorAll('[data-site-editor-text]'))
        .map(node => [node.dataset.siteEditorText, node]));
      for (const [id, text] of baseline.texts) {
        if (baseline.PROTECTED && text.element.closest(baseline.PROTECTED)) continue;
        if (rendered.has(id) && rendered.get(id).parentNode === text.element) {
          editable(rendered.get(id), id, { style: getDraft().patches[id]?.style, layout: getDraft().patches[id]?.layout });
        } else if (text.node.parentNode === text.element && root.contains(text.element)
          && !text.element.closest('[contenteditable],.material-icons,[aria-hidden="true"]')
          && !(baseline.PROTECTED && text.element.closest(baseline.PROTECTED))
          && !text.element.closest('script,style,form,button:not([data-site-editor-static="true"]),input,textarea,select,[data-site-editor-protected]')) {
          const wrapper = element('span'); wrapper.dataset.siteEditorText = id;
          wrapper.textContent = text.node.nodeValue; text.node.replaceWith(wrapper);
          editable(wrapper, id, { style: getDraft().patches[id]?.style, layout: getDraft().patches[id]?.layout }, text.node);
        }
      }
      for (const node of root.querySelectorAll('[data-site-editor-block]')) {
        const block = getDraft().blocks.find(item => item.id === node.dataset.siteEditorBlock);
        if (!block) continue;
        for (const field of node.querySelectorAll('[data-site-editor-field]')) {
          const name = field.dataset.siteEditorField;
          if (!['body', 'title'].includes(name) || (name === 'body' && SOURCE_TYPES.has(block.type))) continue;
          editable(field, `${block.id}:${name}`, { block: block.id, field: name, style: block.style, layout: block.layout });
        }
        const oldTab = node.getAttribute('tabindex'); node.setAttribute('tabindex', '0');
        cleanups.push(() => { if (oldTab === null) node.removeAttribute('tabindex'); else node.setAttribute('tabindex', oldTab); });
      }
      for (const item of baseline.nodes.values()) {
        if (!/^(IMG|VIDEO|AUDIO|TABLE|PRE)$/.test(item.element.tagName)
          && !Array.from(baseline.components?.values() || []).some(visual => visual.element === item.element)) continue;
        const node = item.element, oldTab = node.getAttribute('tabindex'); node.setAttribute('tabindex', '0');
        cleanups.push(() => { if (oldTab === null) node.removeAttribute('tabindex'); else node.setAttribute('tabindex', oldTab); });
      }
    }
    function siblingIds(parentId) {
      const parent = baseline.parents.get(parentId);
      if (!parent) return [];
      const ids = [];
      for (const child of parent.element.children) {
        const blockId = child.dataset.siteEditorBlock;
        if (blockId && getDraft().blocks.some(block => block.id === blockId && block.parent === parentId)) ids.push(blockId);
        else for (const id of parent.ids) {
          if (baseline.nodes.get(id)?.element === child) { ids.push(id); break; }
        }
      }
      return ids;
    }
    function orderDraft(draft, parentId, ids) {
      draft.orders[parentId] = ids;
      // Keep explicit anchors as well, so added blocks remain placed with older renderers.
      for (let index = 0; index < ids.length; index += 1) {
        const block = draft.blocks.find(item => item.id === ids[index]);
        if (block) block.before = ids[index + 1] || '';
      }
    }
    function move(direction, targetId) {
      const item = selectedNow();
      if (!item?.movable || !item.parent) return;
      const ids = siblingIds(item.parent), from = ids.indexOf(item.id);
      const to = targetId ? ids.indexOf(targetId) : from + direction;
      if (from < 0 || to < 0 || to >= ids.length || from === to) return;
      ids.splice(from, 1); ids.splice(to, 0, item.id);
      if (!commit(draft => orderDraft(draft, item.parent, ids))) return;
      reselect(item.id, true); notify('已調整同一容器內的順序。');
    }
    function reselect(id, focus = false) {
      let node = baseline.nodes.get(id)?.element;
      if (!node) node = Array.from(root.querySelectorAll('[data-site-editor-block]')).find(value => value.dataset.siteEditorBlock === id);
      if (node) {
        select(component(node));
        if (focus) (node.querySelector('[contenteditable="true"]') || node).focus({ preventScroll: true });
      }
    }
    function removeSelected() {
      const item = selectedNow();
      if (!item?.deletable || !item.parent || composing) return false;
      const ids = siblingIds(item.parent).filter(id => id !== item.id);
      if (!commit(draft => {
        if (item.added) draft.blocks = draft.blocks.filter(block => block.id !== item.id);
        else draft.patches[item.id] = { ...draft.patches[item.id], deleted: true };
        orderDraft(draft, item.parent, ids);
      })) return false;
      select(null); if (ids.length) reselect(ids[0], true);
      return true;
    }
    function emptyComponent(item) {
      if (!item?.deletable || !item.parent
        || item.element.querySelector('img,audio,video,iframe,canvas,svg,input,button,select,textarea,form,'
          + '[aria-live],[role="status"],[data-managed-news],[data-site-editor-protected]')) return false;
      const walker = doc.createTreeWalker(item.element, global.NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode())) {
        if (!text.nodeValue.replace(/[\s\u200b]/g, '')
          || text.parentElement.closest('[hidden],[data-site-editor-deleted],[aria-hidden="true"],.material-icons')) continue;
        let ancestor = text.parentElement, visible = true;
        while (ancestor && item.element.contains(ancestor)) {
          const style = global.getComputedStyle(ancestor);
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') { visible = false; break; }
          ancestor = ancestor.parentElement;
        }
        if (visible) return false;
      }
      return true;
    }
    function emptyDeletionTarget(item) {
      if (!emptyComponent(item)) return null;
      const isCard = node => node.tagName === 'ARTICLE'
        || (node.tagName === 'DIV' && node.matches('.card,.detail-card,.info-card,.service-card,.news-card'));
      if (item.added || isCard(item.element)) return item;
      let ancestor = item.element.parentElement;
      while (ancestor && ancestor !== root && !/^(MAIN|SECTION)$/.test(ancestor.tagName)) {
        if (isCard(ancestor)) {
          const entry = Array.from(baseline.nodes).find(([, value]) => value.element === ancestor);
          const card = entry && { ...entry[1], id: entry[0], added: false };
          return emptyComponent(card) ? card : item;
        }
        ancestor = ancestor.parentElement;
      }
      return item;
    }
    function insert(type, url = '') {
      const item = selectedNow();
      let parent = item?.parent || baseline.root;
      if (!/^(MAIN|DIV|SECTION|ARTICLE)$/.test(baseline.parents.get(parent)?.element.tagName || '')) {
        let ancestor = baseline.nodes.get(parent);
        while (ancestor && !/^(MAIN|DIV|SECTION|ARTICLE)$/.test(ancestor.element.tagName)) {
          parent = ancestor.parent; ancestor = baseline.nodes.get(parent);
        }
      }
      if (!baseline.parents.has(parent)) { notify('此位置不能新增區塊。'); return false; }
      const id = `block-${global.crypto.randomUUID()}`, ids = siblingIds(parent);
      const index = item && ids.includes(item.id) ? ids.indexOf(item.id) + 1 : ids.length;
      ids.splice(index, 0, id);
      const body = type === 'table' ? '欄位 1\t欄位 2\n內容\t內容' : '';
      const block = { id, parent, before: ids[index + 1] || '', type, title: '', body, url, label: '' };
      if (!commit(draft => { draft.blocks.push(block); orderDraft(draft, parent, ids); })) return false;
      menu.hidden = true; reselect(id, true);
      if (SOURCE_TYPES.has(type)) dialogs.sourceEditor();
      else if (VISUAL_TYPES.has(type) && !MEDIA_TYPES.has(type)) dialogs.componentEditor();
      return true;
    }
    function savedSelection() {
      const selection = global.getSelection();
      if (selection?.rangeCount && recordFor(selection.anchorNode) === recordFor(selection.focusNode)
        && recordFor(selection.anchorNode)) range = selection.getRangeAt(0).cloneRange();
    }
    function restoreSelection() {
      if (!range || !range.commonAncestorContainer.isConnected) return null;
      const record = recordFor(range.commonAncestorContainer);
      if (!record) return null;
      record.element.focus({ preventScroll: true });
      const selection = global.getSelection(); selection.removeAllRanges(); selection.addRange(range);
      return record;
    }
    function format(command, value) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      if (command === 'createLink') {
        const url = global.prompt('連結網址（https、站內路徑、mailto 或 tel）', 'https://');
        if (!url) return;
        value = global.SiteEditorModel.safeURL(url);
        if (!value) { notify('網址不安全或格式錯誤。'); return; }
        restoreSelection();
      }
      doc.execCommand(command, false, value);
      record.dirty = true; savedSelection(); updateSelection();
    }
    function setLayout(key, value) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      const next = { ...record.layout };
      if (value === null || value === '') delete next[key]; else next[key] = value;
      try { rich().applyLayout(record.element, next); } catch (error) { notify(error.message); return; }
      record.layout = next; record.dirty = true; savedSelection(); updateSelection();
    }
    function indentBy(step) {
      const record = restoreSelection();
      if (!record || composing || record.field === 'title') return;
      const anchor = global.getSelection()?.anchorNode;
      const inItem = (anchor?.nodeType === 1 ? anchor : anchor?.parentElement)?.closest('li');
      if (inItem && record.element.contains(inItem)) {
        doc.execCommand(step > 0 ? 'indent' : 'outdent'); record.dirty = true; savedSelection(); updateSelection(); return;
      }
      setLayout('indent', Math.max(0, Math.min(global.SiteEditorModel.MAX_INDENT, (record.layout?.indent || 0) + step)) || null);
    }
    function countText(record) {
      const text = (record.element.innerText ?? record.element.textContent).replace(/\s+/g, ' ').trim();
      const cjk = (text.match(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
      const words = (text.replace(/[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/g, ' ').match(/\S+/g) || []).length;
      return { chars: text.replace(/\s/g, '').length, words: cjk + words };
    }
    function selectedRecord() {
      const item = selectedNow();
      return item && Array.from(records.values()).find(record => record.element === item.element || record.element.contains(item.element)) || null;
    }
    function updateSelection() {
      if (!enabled() || composing) return;
      const selection = global.getSelection(), anchored = recordFor(selection?.anchorNode);
      const record = anchored || recordFor(doc.activeElement);
      if (!record || (anchored && anchored !== recordFor(selection.focusNode)) || record.field === 'title') {
        toolbar.hidden = true; return;
      }
      let rect;
      if (anchored && selection.rangeCount) {
        savedSelection(); rect = selection.getRangeAt(0).getBoundingClientRect();
      } else {
        range = doc.createRange(); range.selectNodeContents(record.element); range.collapse(true);
      }
      toolbar.hidden = false;
      toolbar.querySelector('select[aria-label="段落樣式"]').value = record.style || 'p';
      const counts = countText(record);
      toolbar.querySelector('[data-count]').textContent = `${counts.words} 字詞／${counts.chars} 字元`;
      position(toolbar, rect && (rect.width || rect.height) ? rect : record.element.getBoundingClientRect());
    }
    // Dialogs are optional enhancements; a missing/failed bundle must not
    // prevent the core inline editor and its formatting toolbar from starting.
    if (global.SiteEditorDialogs && typeof global.SiteEditorDialogs.create === 'function') {
      try {
        dialogs = global.SiteEditorDialogs.create({
          baseline, getDraft, mutate, notify, uploadMedia, enabled,
          element, button, floating, position, selectedNow, selectedRecord,
          restoreSelection, recordFor, records, flush, commit, insert,
          reselect, rich, SOURCE_TYPES, MEDIA_TYPES, VISUAL_TYPES,
          getUi: () => ui, getSelected: () => selected,
          setComposing: value => { composing = value; }
        });
      } catch (error) {
        notify('編輯器對話視窗模組初始化失敗；基本文字格式仍可使用。');
        dialogs = null;
      }
    } else {
      notify('編輯器對話視窗模組未載入；基本文字格式仍可使用。');
    }
    const unavailableDialog = () => notify('此進階編輯功能暫時無法使用，請重新整理頁面後再試。');
    dialogs ||= Object.freeze({
      findReplace: unavailableDialog, sourceEditor: unavailableDialog,
      mediaEditor: unavailableDialog, componentEditor: unavailableDialog,
      close() {}, isOpen: () => false, getSourceDraft: () => null,
      setSourceDraft() {}, reset() {}
    });
    function buildUI() {
      ui = element('div', 'site-editor-inline-root');
      toolbar = floating(element('div', 'site-editor-inline-ui site-editor-format-toolbar'));
      toolbar.setAttribute('role', 'toolbar'); toolbar.setAttribute('aria-label', '選取文字格式');
      for (const [command, icon, label, value] of [
        ['bold', 'format_bold', '粗體'], ['italic', 'format_italic', '斜體'],
        ['underline', 'format_underlined', '底線'], ['strikeThrough', 'format_strikethrough', '刪除線'], ['hiliteColor', 'format_color_fill', '螢光標記', '#fff59d'],
        ['subscript', 'subscript', '下標'], ['superscript', 'superscript', '上標'],
        ['createLink', 'link', '加入連結'], ['unlink', 'link_off', '移除連結'],
        ['removeFormat', 'format_clear', '清除格式'], ['undo', 'undo', '復原'], ['redo', 'redo', '重做']
      ]) {
        const node = button(toolbar, icon, label, () => format(command, value));
        const key = SHORTCUTS[command]; if (key) node.title = `${label}（${key}）`;
      }
      const color = element('input'); color.type = 'color'; color.value = '#1f2937';
      color.title = '文字顏色'; color.setAttribute('aria-label', '文字顏色');
      color.addEventListener('input', () => format('foreColor', color.value)); toolbar.append(color);
      const background = element('input'); background.type = 'color'; background.value = '#fff59d';
      background.title = '背景色'; background.setAttribute('aria-label', '背景色');
      background.addEventListener('input', () => format('hiliteColor', background.value)); toolbar.append(background);
      button(toolbar, 'format_color_reset', '清除背景色', () => format('hiliteColor', 'transparent'));
      for (const [key, icon, label] of [['left', 'format_align_left', '靠左'], ['center', 'format_align_center', '置中'],
        ['right', 'format_align_right', '靠右'], ['justify', 'format_align_justify', '左右對齊']]) {
        button(toolbar, icon, label, () => setLayout('align', key));
      }
      button(toolbar, 'format_indent_decrease', '減少縮排', () => indentBy(-1));
      button(toolbar, 'format_indent_increase', '增加縮排', () => indentBy(1));
      button(toolbar, 'find_replace', '尋找與取代', () => dialogs.findReplace()).title = '尋找與取代（Ctrl+H）';
      const pick = (label, options, command) => {
        const select = element('select'); select.setAttribute('aria-label', label);
        select.append(new global.Option(`${label}…`, ''));
        options.forEach(([value, text]) => select.append(new global.Option(text, value)));
        select.addEventListener('change', () => { if (select.value) format(command, select.value); select.value = ''; });
        toolbar.append(select);
      };
      pick('字型', [['rc-sans', '黑體'], ['rc-serif', '明體'], ['rc-kai', '楷體'], ['rc-mono', '等寬字']], 'fontName');
      const layoutPick = (label, key, options) => {
        const select = element('select'); select.setAttribute('aria-label', label);
        select.append(new global.Option(`${label}…`, ''));
        options.forEach(([value, text]) => select.append(new global.Option(text, value)));
        select.addEventListener('change', () => { const v = select.value; select.value = ''; if (v) setLayout(key, v === 'default' ? null : v); });
        toolbar.append(select);
      };
      layoutPick('行高', 'leading', [['default', '預設'], ['tight', '緊湊'], ['relaxed', '寬鬆'], ['loose', '加寬']]);
      layoutPick('字距', 'tracking', [['default', '預設'], ['tight', '緊縮'], ['wide', '加寬'], ['wider', '更寬']]);
      pick('字級', [['2', '小'], ['3', '標準'], ['4', '大'], ['5', '特大'], ['6', '超大']], 'fontSize');
      const style = element('select'); style.setAttribute('aria-label', '段落樣式');
      const labels = ['內文', '標題 1', '標題 2', '標題 3', '引文', '項目清單', '編號清單'];
      STYLES.forEach((value, index) => style.append(new global.Option(labels[index], value)));
      style.addEventListener('change', () => {
        const record = restoreSelection(); if (!record || composing) return;
        record.style = style.value; record.dirty = true; notify('段落樣式將於離開文字時套用。');
      });
      toolbar.append(style);
      const count = element('span', 'site-editor-count'); count.dataset.count = ''; count.setAttribute('aria-live', 'off'); toolbar.append(count);
      toolbar.addEventListener('pointerdown', event => { if (event.target.closest('button')) event.preventDefault(); });
      tools = floating(element('div', 'site-editor-inline-ui site-editor-component-tools'));
      tools.setAttribute('role', 'toolbar'); tools.setAttribute('aria-label', '選取元件工具');
      const add = button(tools, 'add', '在此元件後新增區塊', () => {
        menu.hidden = !menu.hidden; add.setAttribute('aria-expanded', String(!menu.hidden));
        if (!menu.hidden) { position(menu, tools.getBoundingClientRect(), true); menu.querySelector('button').focus(); }
      });
      add.setAttribute('aria-haspopup', 'menu'); add.setAttribute('aria-expanded', 'false');
      button(tools, 'arrow_upward', '向前移動（Alt + ↑）', () => move(-1)).dataset.move = 'up';
      button(tools, 'arrow_downward', '向後移動（Alt + ↓）', () => move(1)).dataset.move = 'down';
      const handle = button(tools, 'drag_indicator', '長按拖曳排序；或使用向前／向後按鈕', () => {});
      handle.style.touchAction = 'none';
      handle.addEventListener('pointerdown', event => {
        const item = selectedNow();
        if (!enabled() || composing || event.button !== 0 || !item?.movable || !item.parent) return;
        event.preventDefault(); cancelHold();
        const start = { x: event.clientX, y: event.clientY, id: event.pointerId };
        hold = { ...start, timer: global.setTimeout(() => {
          hold = null; if (!enabled()) return;
          drag = { ...start, item }; item.element.classList.add('site-editor-dragging');
          suppressClick = true;
        }, 650) };
      });
      button(tools, 'edit_note', '編輯原始內容／表格', () => dialogs.sourceEditor()).dataset.source = '';
      button(tools, 'photo_library', '更換媒體網址', () => dialogs.mediaEditor()).dataset.media = '';
      button(tools, 'tune', '編輯元件屬性', () => dialogs.componentEditor()).dataset.properties = '';
      button(tools, 'delete_outline', '刪除元件', () => {
        if (global.confirm('刪除此元件？尚未儲存或發布。')) removeSelected();
      }).dataset.delete = '';
      menu = floating(element('div', 'site-editor-inline-ui site-editor-insert-menu'));
      menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', '新增區塊');
      for (const [type, icon, label] of TYPES) {
        const node = button(menu, icon, label, () => {
          menu.hidden = true;
          if (MEDIA_TYPES.has(type)) dialogs.mediaEditor(type); else insert(type);
        });
        node.setAttribute('role', 'menuitem');
      }
      ui.append(toolbar, tools, menu); doc.body.append(ui);
    }
    function plainInsert(text) {
      if (doc.execCommand('insertText', false, text)) return;
      const selection = global.getSelection();
      if (!selection?.rangeCount) return;
      const current = selection.getRangeAt(0); current.deleteContents();
      const node = doc.createTextNode(text); current.insertNode(node);
      current.setStartAfter(node); current.collapse(true); selection.removeAllRanges(); selection.addRange(current);
    }
    function cancelHold() {
      if (hold) global.clearTimeout(hold.timer);
      hold = null;
    }
    function pointerDown(event) {
      if (!enabled() || event.button !== 0 || event.target.closest('.site-editor-inline-ui')) return;
      const item = component(event.target);
      if (!item) return;
      select(item); cancelHold();
      const start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      const mediaTarget = Boolean(event.target.closest('img,audio,video'));
      hold = { ...start, timer: global.setTimeout(() => {
        hold = null;
        if (!enabled() || composing) return;
        const media = mediaTarget || /^(IMG|AUDIO|VIDEO)$/.test(item.element.tagName)
          || item.element.querySelector('img,audio,video') && !item.element.querySelector('[contenteditable="true"]');
        if (media) {
          suppressClick = true; select(item);
          tools.querySelector('[data-delete]').focus({ preventScroll: true });
          notify('媒體已選取；按垃圾桶確認刪除，或按 Escape 取消。'); return;
        }
        // Long-press inside text belongs to native selection; the component handle reorders it.
        if (event.target.closest('[contenteditable="true"]')) return;
        if (!item.movable || !item.parent) return;
        drag = { ...start, item }; item.element.classList.add('site-editor-dragging');
        suppressClick = true; notify('拖曳至同一容器內的元件；也可使用 Alt + ↑／↓。');
      }, 650) };
    }
    function pointerMove(event) {
      if (hold && (Math.abs(event.clientX - hold.x) > 10 || Math.abs(event.clientY - hold.y) > 10)) cancelHold();
      if (!drag) return;
      event.preventDefault();
      drag.target = component(doc.elementFromPoint(event.clientX, event.clientY));
    }
    function endDrag(cancelled) {
      cancelHold();
      if (!drag) return;
      const previous = drag; drag = null;
      previous.item.element.classList.remove('site-editor-dragging');
      if (!cancelled && previous.target?.parent === previous.item.parent && previous.target.id !== previous.item.id) {
        select(previous.item); move(0, previous.target.id);
      }
    }
    function keydown(event) {
      if (!enabled() || event.isComposing || composing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        cancelHold(); endDrag(true); toolbar.hidden = true; menu.hidden = true;
        if (dialogs?.isOpen()) dialogs.close(); return;
      }
      const ownUI = event.target.closest?.('.site-editor-inline-ui');
      if (ownUI) {
        if (event.target.closest('[role="menu"]') && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const buttons = Array.from(menu.querySelectorAll('button')), index = buttons.indexOf(doc.activeElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus();
        }
        return;
      }
      if (!root.contains(event.target)) return;
      select(component(event.target));
      if ((event.ctrlKey || event.metaKey) && !event.altKey && ['k', 'h'].includes(event.key.toLowerCase()) && recordFor(event.target)) {
        event.preventDefault(); savedSelection();
        if (event.key.toLowerCase() === 'k') format('createLink'); else dialogs.findReplace();
        return;
      }
      if (event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault(); move(event.key === 'ArrowUp' ? -1 : 1); return;
      }
      if (event.altKey && (event.key === '+' || event.key === '=')) {
        event.preventDefault(); menu.hidden = false; position(menu, tools.getBoundingClientRect(), true); menu.querySelector('button').focus(); return;
      }
      if (!['Backspace', 'Delete'].includes(event.key)) return;
      const item = selectedNow();
      if (!item?.deletable || !item.parent) return;
      // Empty text may contain browser-created <br> placeholders, but never erase media or nested widgets.
      const target = emptyDeletionTarget(item);
      if (target) { event.preventDefault(); select(target); removeSelected(); }
    }
    function start() {
      if (running || !active() || !root?.querySelectorAll) return;
      running = true; wrap(); buildUI();
      listen(root, 'click', event => {
        if (!enabled()) return;
        if (event.target.closest('a')) event.preventDefault();
        if (suppressClick) { event.preventDefault(); suppressClick = false; return; }
        select(component(event.target));
      }, true);
      listen(root, 'focusin', event => {
        if (enabled()) { select(component(event.target)); updateSelection(); }
      });
      listen(root, 'input', event => {
        const record = recordFor(event.target); if (!enabled() || !record) return;
        record.dirty = true;
        if (!composing && !event.isComposing && ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) {
          const item = component(event.target);
          const target = emptyDeletionTarget(item);
          if (target) { select(target); removeSelected(); }
        }
      });
      listen(root, 'compositionstart', () => { composing = true; cancelHold(); toolbar.hidden = true; });
      listen(root, 'compositionend', event => {
        composing = false; const record = recordFor(event.target); if (record) record.dirty = true;
      });
      listen(root, 'focusout', event => {
        if (composing || ui?.contains(event.relatedTarget) || recordFor(event.target) === recordFor(event.relatedTarget)) return;
        if (recordFor(event.target)) {
          const next = recordFor(event.relatedTarget), oldTarget = event.relatedTarget;
          if (flush() && next && !oldTarget.isConnected) {
            Promise.resolve().then(() => {
              if (enabled() && !ui?.contains(doc.activeElement)) records.get(next.id)?.element.focus({ preventScroll: true });
            });
          }
        }
      });
      listen(root, 'paste', event => {
        const record = recordFor(event.target); if (!enabled() || !record) return;
        event.preventDefault(); plainInsert((event.clipboardData?.getData('text/plain') || '').slice(0, 12000)); record.dirty = true;
      });
      listen(root, 'drop', event => { if (enabled()) event.preventDefault(); });
      listen(root, 'dragstart', event => { if (enabled()) event.preventDefault(); });
      listen(root, 'contextmenu', event => {
        if (enabled() && (drag || event.target.closest('img,audio,video'))) event.preventDefault();
      });
      listen(root, 'beforeinput', event => {
        if (!enabled()) return;
        if (event.inputType === 'insertFromDrop' || event.inputType === 'insertHTML') event.preventDefault();
        if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromPasteAsQuotation') {
          const record = recordFor(event.target);
          if (!record) return;
          event.preventDefault();
          const text = event.dataTransfer?.getData('text/plain') ?? event.data;
          if (typeof text === 'string') { plainInsert(text.slice(0, 12000)); record.dirty = true; }
        }
      });
      listen(doc, 'selectionchange', updateSelection);
      listen(doc, 'keydown', keydown);
      listen(root, 'pointerdown', pointerDown);
      listen(doc, 'pointermove', pointerMove, { passive: false });
      listen(doc, 'pointerup', () => endDrag(false));
      listen(doc, 'pointercancel', () => endDrag(true));
      const reposition = () => {
        cancelHold();
        if (selected) { const item = selectedNow(); if (item) position(tools, item.element.getBoundingClientRect(), true); }
        updateSelection();
      };
      listen(global, 'scroll', reposition, true); listen(global, 'resize', reposition);
      if (global.visualViewport) {
        listen(global.visualViewport, 'resize', reposition);
        listen(global.visualViewport, 'scroll', reposition);
      }
    }
    function stop() {
      if (!running) return;
      running = false; composing = false; cancelHold(); endDrag(true);
      listeners.splice(0).forEach(remove => remove());
      selected?.element.classList.remove('site-editor-selected'); selected = null;
      cleanups.splice(0).reverse().forEach(cleanup => cleanup());
      records.clear(); ui?.remove(); ui = null; dialogs?.reset(); range = null;
    }
    function refresh() {
      if (!running) return;
      // The controller must stop before replacing DOM; do not disrupt a live caret on a plain refresh.
      wrap();
      const item = selectedNow(); if (item) select(item);
    }
    return Object.freeze({ start, stop, refresh, flush });
  }
  global.SiteEditorInline = Object.freeze({ create });
})(globalThis);
