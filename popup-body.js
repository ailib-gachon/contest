'use strict';

window.contestPopupBody = (() => {
  function tableCells(line) {
    const text = line.trim();
    // Keep escaped pipes inside a cell and decode escapes used in public notices.
    const cells = [''];
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (char === '\\' && /[|*\\]/.test(text[index + 1] ?? '')) {
        cells[cells.length - 1] += text[++index];
      } else if (char === '|') {
        cells.push('');
      } else {
        cells[cells.length - 1] += char;
      }
    }
    if (cells.length < 2) return [];
    if (text.startsWith('|')) cells.shift();
    if (cells.at(-1) === '') cells.pop();
    return cells.map((cell) => cell.trim());
  }

  function renderTable(doc, headers, separators, rows) {
    const scroll = doc.createElement('div');
    scroll.className = 'popup-table-scroll';
    scroll.tabIndex = 0;
    scroll.setAttribute('role', 'region');
    scroll.setAttribute('aria-label', '공지사항 표');
    const table = doc.createElement('table');
    table.className = 'popup-table';
    const align = separators.map((mark) => mark.endsWith(':') ? (mark.startsWith(':') ? 'center' : 'right') : 'left');

    function appendRow(section, values, heading = false) {
      const row = section.insertRow();
      values.forEach((value, column) => {
        const cell = doc.createElement(heading ? 'th' : 'td');
        if (heading) cell.scope = 'col';
        cell.dataset.align = align[column];
        cell.textContent = value;
        row.append(cell);
      });
    }

    appendRow(table.createTHead(), headers, true);
    const body = table.createTBody();
    rows.forEach((row) => appendRow(body, row));
    scroll.append(table);
    return scroll;
  }

  function render(container, text) {
    const doc = container.ownerDocument;
    const content = doc.createDocumentFragment();
    const lines = text.split(/\r\n?|\n/);
    let paragraph = [];
    function flushText() {
      const prose = paragraph.join('\n').trim();
      if (prose) {
        const p = doc.createElement('p');
        p.textContent = prose;
        content.append(p);
      }
      paragraph = [];
    }

    for (let index = 0; index < lines.length;) {
      const headers = tableCells(lines[index]);
      const separators = tableCells(lines[index + 1] ?? '');
      if (!headers.length || headers.length !== separators.length ||
          !separators.every((cell) => /^:?-+:?$/.test(cell))) {
        paragraph.push(lines[index++]);
        continue;
      }

      flushText();
      const rows = [];
      index += 2;
      for (; index < lines.length; index++) {
        const row = tableCells(lines[index]);
        if (row.length !== headers.length) break;
        rows.push(row);
      }
      content.append(renderTable(doc, headers, separators, rows));
    }
    flushText();
    container.replaceChildren(content);
  }

  return Object.freeze({ render });
})();
