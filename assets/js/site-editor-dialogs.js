// Site-editor dialogs (#109 工作包7 結構拆分): find/replace, source,
// media and component editors extracted from site-editor-inline.js.
// The inline editor creates one instance per editing session and passes
// an explicit context (DOM helpers, draft access, selection accessors,
// IME composing state); dialog/source-draft state is owned here and
// reached only through the returned API. No behaviour change.
(function (global) {
  'use strict';
  function create(ctx) {
    const {
      baseline, getDraft, mutate, notify, uploadMedia, enabled,
      element, button, floating, position, selectedNow, selectedRecord,
      restoreSelection, recordFor, records, flush, commit, insert,
      reselect, rich, SOURCE_TYPES, MEDIA_TYPES, VISUAL_TYPES
    } = ctx;
    const doc = global.document;
    let dialog = null, sourceDraft = null;
    function findReplace() {
      const record = restoreSelection() || selectedRecord();
      if (!record || record.field === 'title') return;
      const pane = makeDialog('尋找與取代（僅限目前這段文字）');
      const find = element('input'); find.setAttribute('aria-label', '尋找'); find.placeholder = '尋找';
      const replace = element('input'); replace.setAttribute('aria-label', '取代為'); replace.placeholder = '取代為';
      const status = element('p', '', ''); status.setAttribute('role', 'status');
      pane.append(find, replace, status);
      const block = record.element.closest('[data-site-editor-field]')
        || record.element.closest('p,h1,h2,h3,h4,h5,h6,li,td,th,blockquote,pre,figcaption')
        || record.element;
      const groups = () => {
        const found = [];
        let current = [];
        const boundary = () => {
          if (current.length) found.push(current);
          current = [];
        };
        const visit = node => {
          if (node.nodeType === 3) {
            const owner = recordFor(node);
            if (owner) current.push({ node, owner });
            else boundary();
            return;
          }
          if (node.nodeType !== 1) return;
          const isRecord = Array.from(records.values()).some(item => item.element === node);
          if (!isRecord && baseline.PROTECTED && node.matches(baseline.PROTECTED)) {
            boundary();
            return;
          }
          Array.from(node.childNodes).forEach(visit);
        };
        visit(block);
        boundary();
        return found.map(nodes => {
          let text = '';
          const segments = nodes.map(({ node, owner }) => {
            const segment = { node, owner, start: text.length, end: text.length + node.nodeValue.length };
            text += node.nodeValue;
            return segment;
          });
          return { text, segments };
        });
      };
      const search = () => {
        const matches = [];
        if (find.value) groups().forEach(group => {
          let from = 0, index;
          while ((index = group.text.indexOf(find.value, from)) !== -1) {
            matches.push({ ...group, start: index, end: index + find.value.length });
            from = index + find.value.length;
          }
        });
        return { matches };
      };
      const total = () => search().matches.length;
      find.addEventListener('input', () => { status.textContent = find.value ? `找到 ${total()} 處` : ''; });
      button(pane, 'find_replace', '全部取代', () => {
        if (!find.value) return;
        const { matches } = search();
        const affected = new Set();
        for (const match of matches.reverse()) {
          const touched = match.segments.filter(segment => segment.start < match.end && segment.end > match.start);
          if (!touched.length) continue;
          touched.forEach(segment => affected.add(segment.owner));
          const first = touched[0], last = touched[touched.length - 1];
          const firstOffset = match.start - first.start;
          const lastOffset = match.end - last.start;
          if (first === last) {
            first.node.nodeValue = first.node.nodeValue.slice(0, firstOffset)
              + replace.value + first.node.nodeValue.slice(lastOffset);
          } else {
            first.node.nodeValue = first.node.nodeValue.slice(0, firstOffset) + replace.value;
            touched.slice(1, -1).forEach(segment => { segment.node.nodeValue = ''; });
            last.node.nodeValue = last.node.nodeValue.slice(lastOffset);
          }
        }
        const count = matches.length;
        if (count) affected.forEach(item => { item.dirty = true; });
        status.textContent = `已取代 ${count} 處；離開文字時儲存。`;
      });
      find.focus();
    }
    function closeDialog() {
      dialog?.remove(); dialog = null; sourceDraft = null; ctx.setComposing(false);
      const current = ctx.getSelected(); if (current) reselect(current.id, true);
    }
    function makeDialog(title) {
      dialog?.remove();
      dialog = floating(element('section', 'site-editor-inline-ui site-editor-insert-menu'));
      dialog.hidden = false; dialog.setAttribute('role', 'dialog'); dialog.setAttribute('aria-label', title);
      dialog.style.maxHeight = '80vh'; dialog.style.overflow = 'auto';
      dialog.append(element('h3', '', title)); ctx.getUi().append(dialog);
      dialog.addEventListener('compositionstart', () => { ctx.setComposing(true); });
      dialog.addEventListener('compositionend', () => { ctx.setComposing(false); });
      button(dialog, 'close', '關閉', closeDialog);
      position(dialog, selectedNow()?.element.getBoundingClientRect() || { left: 16, top: 70, bottom: 70 }, true);
      return dialog;
    }
    function sourceEditor() {
      if (!flush()) return;
      const item = selectedNow(), block = item?.added && getDraft().blocks.find(value => value.id === item.id);
      if (!block || !SOURCE_TYPES.has(block.type)) return;
      const pane = makeDialog(block.type === 'table' ? '編輯表格（Tab 分欄、換行分列；< 併入左格、^ 併入上格）' : '編輯原始碼');
      const label = element('label', '', '原始內容');
      const input = element('textarea'); input.value = block.body; input.maxLength = 12000;
      input.setAttribute('aria-label', '原始內容'); input.rows = 9; label.append(input); pane.append(label);
      if (block.type === 'table') {
        // Grid tools edit the tab/newline source in the textarea so both views stay in sync.
        const grid = element('div', 'site-editor-grid'); pane.append(grid);
        const read = () => input.value.split('\n').map(line => line.split('\t'));
        const write = rows => {
          const width = Math.max(1, ...rows.map(row => row.length));
          const text = rows.map(row => Array.from({ length: width }, (_, index) => row[index] ?? '').join('\t')).join('\n');
          if (rows.length > 100 || width > 30 || text.length > 12000) { notify('表格最多 100 列、30 欄。'); return; }
          input.value = text; renderPreview(); draw();
        };
        let focus = [0, 0];
        const draw = () => {
          const rows = read(); grid.replaceChildren();
          const table = element('table');
          rows.forEach((row, r) => {
            const tr = element('tr');
            Array.from({ length: Math.max(...rows.map(item => item.length)) }, (_, c) => row[c] ?? '').forEach((cell, c) => {
              const td = element('td'), field = element('input'); field.value = cell;
              field.setAttribute('aria-label', `第 ${r + 1} 列第 ${c + 1} 欄`);
              field.addEventListener('focus', () => { focus = [r, c]; });
              field.addEventListener('input', () => {
                const next = read(); while (next[r].length <= c) next[r].push('');
                next[r][c] = field.value.replace(/[\t\n]/g, ' '); input.value = next.map(item => item.join('\t')).join('\n'); renderPreview();
              });
              td.append(field); tr.append(td);
            });
            table.append(tr);
          });
          grid.append(table);
        };
        const tool = (icon, label, change) => button(pane, icon, label, () => {
          const rows = read();
          const r = Math.max(0, Math.min(focus[0], rows.length - 1));
          const c = Math.max(0, Math.min(focus[1], width(rows) - 1));
          focus = [r, c];
          change(rows, r, c);
          write(rows);
        });
        const width = rows => Math.max(...rows.map(row => row.length));
        const span = (rows, r, c) => {
          while (c > 0 && rows[r][c] === '<') c -= 1;
          while (r > 0 && rows[r][c] === '^') r -= 1;
          let r2 = r, c2 = c;
          while (rows[r][c2 + 1] === '<') c2 += 1;
          while (rows[r2 + 1] && rows[r2 + 1][c] === '^') r2 += 1;
          return { r, c, r2, c2 };
        };
        tool('call_merge', '向右合併儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          if (s.c2 + 1 >= width(rows) || ['<', '^'].includes(rows[s.r][s.c2 + 1])) return;
          const neighbor = span(rows, s.r, s.c2 + 1);
          if (neighbor.r !== s.r || neighbor.c !== s.c2 + 1 || neighbor.r2 !== s.r2) return;
          for (let y = neighbor.r; y <= neighbor.r2; y += 1) {
            for (let x = neighbor.c; x <= neighbor.c2; x += 1) rows[y][x] = '<';
          }
          focus = [s.r, s.c];
        });
        tool('vertical_align_bottom', '向下合併儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          if (s.r2 + 1 >= rows.length || ['<', '^'].includes(rows[s.r2 + 1][s.c])) return;
          const neighbor = span(rows, s.r2 + 1, s.c);
          if (neighbor.r !== s.r2 + 1 || neighbor.c !== s.c || neighbor.c2 !== s.c2) return;
          for (let y = neighbor.r; y <= neighbor.r2; y += 1) {
            for (let x = neighbor.c; x <= neighbor.c2; x += 1) rows[y][x] = x === s.c ? '^' : '<';
          }
          focus = [s.r, s.c];
        });
        tool('call_split', '拆分儲存格', (rows, r, c) => {
          const s = span(rows, r, c);
          for (let y = s.r; y <= s.r2; y += 1) for (let x = s.c; x <= s.c2; x += 1) if (y !== s.r || x !== s.c) rows[y][x] = '';
          focus = [s.r, s.c];
        });
        tool('keyboard_double_arrow_up', '上方插入列', (rows, r) => rows.splice(r, 0, Array(width(rows)).fill('')));
        tool('keyboard_double_arrow_down', '下方插入列', (rows, r) => rows.splice(r + 1, 0, Array(width(rows)).fill('')));
        tool('keyboard_double_arrow_left', '左方插入欄', (rows, r, c) => rows.forEach(row => row.splice(c, 0, '')));
        tool('keyboard_double_arrow_right', '右方插入欄', (rows, r, c) => rows.forEach(row => row.splice(c + 1, 0, '')));
        tool('arrow_upward', '此列上移', (rows, r) => { if (r > 0) { [rows[r - 1], rows[r]] = [rows[r], rows[r - 1]]; focus[0] = r - 1; } });
        tool('arrow_downward', '此列下移', (rows, r) => { if (r < rows.length - 1) { [rows[r + 1], rows[r]] = [rows[r], rows[r + 1]]; focus[0] = r + 1; } });
        tool('arrow_back', '此欄左移', (rows, r, c) => { if (c > 0) { rows.forEach(row => { [row[c - 1], row[c]] = [row[c], row[c - 1]]; }); focus[1] = c - 1; } });
        tool('arrow_forward', '此欄右移', (rows, r, c) => { if (c < width(rows) - 1) { rows.forEach(row => { [row[c + 1], row[c]] = [row[c], row[c + 1]]; }); focus[1] = c + 1; } });
        tool('table_rows', '刪除此列', (rows, r) => { if (rows.length > 1) rows.splice(r, 1); focus[0] = Math.max(0, r - (r >= rows.length ? 1 : 0)); });
        tool('view_column', '刪除此欄', (rows, r, c) => { if (width(rows) > 1) { rows.forEach(row => row.splice(c, 1)); focus[1] = Math.max(0, c - (c >= width(rows) ? 1 : 0)); } });
        pane.draw = draw;
      }
      const language = element('input'); language.value = block.language || ''; language.maxLength = 40;
      language.setAttribute('aria-label', '程式語言'); language.placeholder = '程式語言';
      if (block.type === 'code') pane.append(language);
      const preview = element('div'); preview.setAttribute('aria-label', '預覽'); pane.append(preview);
      sourceDraft = { id: block.id, body: block.body, language: block.language || '', dirty: false };
      function renderPreview(event) {
        if (sourceDraft) {
          sourceDraft.body = input.value; sourceDraft.language = language.value;
          sourceDraft.dirty = input.value !== block.body || language.value !== (block.language || '');
        }
        if (event?.target === input && !composing && !event.isComposing
          && ['deleteContentBackward', 'deleteContentForward'].includes(event.inputType) && !input.value && !block.title) {
          if (removeSelected()) closeDialog(); return;
        }
        preview.replaceChildren();
        if (rich()?.render) {
          try { preview.append(rich().render({ ...block, body: input.value, language: language.value })); }
          catch { preview.textContent = input.value; }
        } else preview.textContent = input.value;
      }
      input.addEventListener('input', event => { renderPreview(event); pane.draw?.(); }); language.addEventListener('input', renderPreview);
      input.addEventListener('keydown', event => {
        if (['Backspace', 'Delete'].includes(event.key) && !event.isComposing && !composing
          && !input.value && !block.title) {
          event.preventDefault(); if (removeSelected()) closeDialog(); return;
        }
        if (event.key !== 'Tab' || event.shiftKey || block.type !== 'table') return;
        event.preventDefault(); input.setRangeText('\t', input.selectionStart, input.selectionEnd, 'end'); renderPreview(); pane.draw?.();
      });
      button(pane, 'check', '套用原始內容', () => {
        if (!flush()) return;
        closeDialog(); reselect(block.id, true);
      });
      renderPreview(); pane.draw?.(); input.focus();
    }
    function mediaEditor(type) {
      if (!flush()) return;
      const item = selectedNow();
      const existing = !type && item?.added && getDraft().blocks.find(value => value.id === item.id);
      const kind = type || existing?.type;
      if (!MEDIA_TYPES.has(kind)) return;
      const pane = makeDialog('媒體網址／媒體庫');
      const label = element('label', '', '公開媒體網址');
      const input = element('input'); input.type = 'url'; input.value = existing?.url || '';
      input.setAttribute('aria-label', '公開媒體網址'); label.append(input); pane.append(label);
      const library = element('select'); library.hidden = true; library.setAttribute('aria-label', '現有公開媒體網址');
      library.append(new global.Option('選擇網站現有媒體', ''));
      const urls = new Set();
      for (const node of root.querySelectorAll('img[src],audio[src],video[src],source[src]')) {
        if (node.closest('form,[data-site-editor-protected]') || (baseline.PROTECTED && node.closest(baseline.PROTECTED))) continue;
        if (global.SiteEditorModel.safeURL(node.getAttribute('src'))) urls.add(node.getAttribute('src'));
      }
      for (const block of getDraft().blocks) if (MEDIA_TYPES.has(block.type) && block.url) urls.add(block.url);
      for (const url of urls) library.append(new global.Option(url, url));
      library.addEventListener('change', () => { if (library.value) input.value = library.value; });
      pane.append(library);
      button(pane, 'photo_library', '開啟媒體庫網址', () => { library.hidden = false; library.focus(); });
      const file = element('input'); file.type = 'file'; file.hidden = true;
      file.accept = ['image', 'logo'].includes(kind) ? 'image/png,image/jpeg,image/webp,image/gif'
        : kind === 'audio' ? 'audio/mpeg,audio/ogg,audio/wav' : 'video/mp4,video/webm';
      file.setAttribute('aria-label', '選擇本機媒體'); pane.append(file);
      const upload = button(pane, 'upload_file', uploadMedia ? '上傳本機媒體（上傳後即公開）'
        : '本機上傳未開放，請使用公開網址', () => file.click());
      upload.disabled = typeof uploadMedia !== 'function';
      file.addEventListener('change', async () => {
        const asset = file.files?.[0]; if (!asset || !enabled() || !uploadMedia) return;
        const allowed = file.accept.split(',');
        if (!allowed.includes(asset.type) || !asset.size || asset.size > 10485760) {
          notify('請選擇格式相符且 10 MB 以內的媒體。'); return;
        }
        upload.disabled = true;
        try {
          const url = await uploadMedia(asset);
          if (!enabled() || dialog !== pane || !url) return;
          if (!global.SiteEditorModel.safeURL(url) || !/^https?:\/\//i.test(url)) throw new Error('媒體網址不安全。');
          input.value = url; notify('媒體已公開上傳；請套用網址至草稿。');
        } catch (error) { if (enabled()) notify(error.message || '上傳失敗，請改用公開網址。'); }
        finally { if (upload.isConnected) upload.disabled = false; file.value = ''; }
      });
      pane.append(element('p', '', uploadMedia
        ? '檔案上傳後即公開，請勿使用私人或健康資料。10 MB 以內；公開網址亦可直接貼上。'
        : '未開放網站媒體上傳；問卷照片屬私人資料。請貼上已授權的公開媒體網址。'));
      button(pane, 'check', '套用媒體網址', () => {
        const url = global.SiteEditorModel.safeURL(input.value.trim());
        if (!url || !/^(https?:\/\/|\/(?!\/))/i.test(url)) { notify('媒體須使用 https、http 或站內公開網址。'); return; }
        if (existing) {
          if (!commit(draft => {
            const target = draft.blocks.find(value => value.id === existing.id); if (target) target.url = url;
          })) return;
        } else if (!insert(kind, url)) return;
        closeDialog();
      });
      input.focus();
    }
    function componentEditor() {
      if (!flush()) return;
      const item = selectedNow();
      if (!item) return;
      const block = item.added && getDraft().blocks.find(value => value.id === item.id);
      const visual = !item.added && baseline.components?.get(item.id);
      const kind = block?.type || visual?.type;
      if (!VISUAL_TYPES.has(kind)) return;
      const patch = getDraft().patches[item.id] || {};
      const linked = !block && kind !== 'button' && visual?.element.closest('a[href]');
      const linkedEntry = linked && Array.from(baseline.links).find(([, value]) => value.element === linked);
      const pane = makeDialog('元件屬性');
      const fields = {};
      function field(name, title, value, options) {
        const label = element('label', '', title);
        const input = element(options ? 'select' : 'input');
        if (options) for (const option of options) input.append(new global.Option(option, option));
        else input.maxLength = name === 'url' || name === 'src' || name === 'href' ? 2048 : name === 'icon' ? 64 : 300;
        input.value = value; input.setAttribute('aria-label', title);
        label.append(input); pane.append(label); fields[name] = input;
      }
      if (['image', 'logo'].includes(kind)) {
        field(block ? 'url' : 'src', '圖片網址', block ? block.url : patch.src ?? visual.element.getAttribute('src') ?? '');
        field('alt', '替代文字', block ? block.alt ?? block.title : patch.alt ?? visual.element.getAttribute('alt') ?? '');
      }
      if (kind === 'icon') field('icon', 'Material 圖示名稱', block ? block.icon || 'star' : patch.icon ?? visual.element.textContent.trim());
      if (linkedEntry) field('href', '連結網址', getDraft().patches[linkedEntry[0]]?.href ?? linked.getAttribute('href'));
      if (block && (kind === 'icon' || kind === 'button')) field('label', kind === 'icon' ? '圖示說明' : '按鈕文字', block.label);
      if (kind === 'button') {
        if (block || visual.element.tagName === 'A') field(block ? 'url' : 'href', '連結網址', block ? block.url : patch.href ?? visual.element.getAttribute('href') ?? '');
        if (block) field('icon', 'Material 圖示名稱（可留空）', block.icon || '');
        field('variant', '按鈕樣式', (block || patch).variant || 'primary', global.SiteEditorModel.VARIANTS);
      }
      if (['image', 'logo'].includes(kind)) {
        const current = (block || patch).layout || {};
        const pick = (title, options, value) => {
          const label = element('label', '', title), select = element('select');
          select.setAttribute('aria-label', title);
          options.forEach(([v, text]) => select.append(new global.Option(text, v)));
          select.value = value; label.append(select); pane.append(label); return select;
        };
        const widthSelect = pick('圖片寬度', [['', '預設'], ['25', '25%'], ['50', '50%'], ['75', '75%'], ['100', '100%']], current.width ? String(current.width) : '');
        const alignSelect = pick('圖片對齊', [['', '預設'], ['left', '靠左'], ['center', '置中'], ['right', '靠右']], current.align || '');
        fields.layout = { get value() {
          const next = {};
          if (widthSelect.value) next.width = Number(widthSelect.value);
          if (alignSelect.value) next.align = alignSelect.value;
          return next;
        } };
      }
      pane.append(element('p', '', '僅支援安全網址、Material 圖示名稱與預設按鈕樣式；不接受 HTML、SVG 或任意 CSS。功能按鈕、表單與動態工具由程式管理，不能移除。'));
      button(pane, 'check', '套用元件屬性', () => {
        const values = Object.fromEntries(Object.entries(fields).map(([name, input]) => [name, input.value]));
        if (values.layout && !Object.keys(values.layout).length && !(block || patch).layout) delete values.layout;
        function apply(draft) {
          if (block) {
            const target = draft.blocks.find(value => value.id === item.id);
            if (!target) return;
            Object.assign(target, values);
            if (kind === 'button' && !values.icon) delete target.icon;
          } else {
            const own = { ...values };
            if (linkedEntry) {
              draft.patches[linkedEntry[0]] = { ...draft.patches[linkedEntry[0]], href: own.href };
              delete own.href;
            }
            draft.patches[item.id] = { ...draft.patches[item.id], ...own };
          }
        }
        try {
          const candidate = JSON.parse(JSON.stringify(getDraft())); apply(candidate);
          global.SiteEditorModel.normalize(candidate);
        } catch (error) { notify(error.message); return; }
        if (!commit(apply)) return;
        closeDialog(); reselect(item.id, true);
      });
      pane.querySelector('input,select')?.focus();
    }
    const SHORTCUTS = { bold: 'Ctrl+B', italic: 'Ctrl+I', underline: 'Ctrl+U', createLink: 'Ctrl+K', undo: 'Ctrl+Z', redo: 'Ctrl+Y' };
    return Object.freeze({
      findReplace, sourceEditor, mediaEditor, componentEditor,
      close: closeDialog,
      isOpen: () => Boolean(dialog),
      getSourceDraft: () => sourceDraft,
      setSourceDraft: value => { sourceDraft = value; },
      reset: () => { dialog = null; sourceDraft = null; }
    });
  }
  global.SiteEditorDialogs = Object.freeze({ create });
})(globalThis);
