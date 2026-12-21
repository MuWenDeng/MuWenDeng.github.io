const { workbook } = require('./weekly-core');
const { fields, headers } = workbook;

const columnWidths = [116, 124, 287, 106, 186, 125, 168];
const margin = 24;
const tableWidth = columnWidths.reduce((total, width) => total + width, 0);
const width = tableWidth + margin * 2;
const tableTop = 120;
const headerHeight = 48;
const padding = 9;
const lineHeight = 34;
const bodyFont = '25px sans-serif';
const maxHeight = 3600;
const pageBodyHeight = maxHeight - tableTop - headerHeight - margin;
const linesPerPage = Math.floor((pageBodyHeight - padding * 2) / lineHeight);

function wrap(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of String(text ?? '').split(/\r\n|\r|\n/)) {
    let line = '';
    for (const char of paragraph) {
      if (line && ctx.measureText(line + char).width > maxWidth) {
        lines.push(line);
        line = '';
      }
      line += char;
    }
    lines.push(line);
  }
  return lines;
}

function* tablePages(ctx, groups) {
  let page = [];
  let height = 0;
  for (const [index, group] of groups.filter(group => group.rows.length).entries()) {
    const fill = group.id === 'meeting' ? '#fff1cf' : group.id === 'focus' ? '#e3eef8'
      : index % 2 ? '#f2f7f5' : '#ffffff';
    for (const entry of group.rows) {
      ctx.font = bodyFont;
      const values = [group.label, ...fields.map(field => group.id === 'meeting' && field === 'category' ? '' : entry[field])];
      const cells = values.map((value, column) => wrap(ctx, value, columnWidths[column] - padding * 2));
      const lines = Math.max(...cells.map(cell => cell.length));
      for (let start = 0; start < lines; start += linesPerPage) {
        const segmentLines = Math.min(lines - start, linesPerPage);
        const rowHeight = segmentLines * lineHeight + padding * 2;
        if (height + rowHeight > pageBodyHeight) {
          yield { rows: page, height };
          page = [];
          height = 0;
        }
        // An unusually long cell can span images. Repeat the date and category for context.
        const segment = cells.map((cell, column) => (start && column < 2 && start >= cell.length)
          ? cell.slice(0, segmentLines) : cell.slice(start, start + segmentLines));
        page.push({ cells: segment, fill, height: rowHeight });
        height += rowHeight;
      }
    }
  }
  if (page.length) yield { rows: page, height };
}

function drawRow(ctx, cells, y, height, fill) {
  ctx.fillStyle = fill;
  ctx.fillRect(margin, y, tableWidth, height);
  ctx.strokeStyle = '#aabfc4';
  ctx.fillStyle = '#142b37';
  let x = margin;
  cells.forEach((lines, index) => {
    const columnWidth = columnWidths[index];
    ctx.strokeRect(x + 0.5, y + 0.5, columnWidth, height);
    lines.forEach((line, i) => ctx.fillText(line, x + padding, y + height / 2 + (i - (lines.length - 1) / 2) * lineHeight));
    x += columnWidth;
  });
}

function drawPage(ctx, page, height, range, number) {
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#103541';
  ctx.font = 'bold 36px sans-serif';
  ctx.fillText('周计划整理版', margin, 46);
  ctx.font = bodyFont;
  ctx.fillStyle = '#506572';
  ctx.fillText(range, margin, 88);
  ctx.textAlign = 'right';
  ctx.fillText(`第 ${number} 张`, width - margin, 88);
  ctx.textAlign = 'left';
  ctx.font = 'bold 25px sans-serif';
  drawRow(ctx, headers.map(header => [header]), tableTop, headerHeight, '#dceeea');
  ctx.font = bodyFont;
  let y = tableTop + headerHeight;
  for (const row of page.rows) {
    drawRow(ctx, row.cells, y, row.height, row.fill);
    y += row.height;
  }
}

async function renderWeeklyImages(canvas, groups, range) {
  const paths = [];
  const ctx = canvas.getContext('2d');
  for (const page of tablePages(ctx, groups)) {
    const height = tableTop + headerHeight + page.height + margin;
    canvas.width = width;
    canvas.height = height;
    drawPage(ctx, page, height, range, paths.length + 1);
    const { tempFilePath } = await new Promise((resolve, reject) => wx.canvasToTempFilePath({
      canvas, width, height, destWidth: width, destHeight: height, fileType: 'png', success: resolve, fail: reject,
    }));
    paths.push(tempFilePath);
  }
  return paths;
}

module.exports = { renderWeeklyImages };
