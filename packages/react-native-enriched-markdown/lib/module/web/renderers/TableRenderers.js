"use strict";

import { tableBodyRowStyle } from "../styles.js";
import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";

const SHORT_COLUMN_NOWRAP_EM_COMPACT = 6.5;
const SHORT_COLUMN_NOWRAP_EM_WIDE = 5.5;
const SHORT_HEADER_NOWRAP_EM_COMPACT = 6.5;
const SHORT_HEADER_NOWRAP_EM_WIDE = 4.5;
const HEAVY_PROSE_DEMAND_EM = 24;
const HEAVY_PROSE_MIN_EM = 11.5;
const REFERENCE_TABLE_WIDTH_PX = 760;
const WIDE_TABLE_MAX_CELL_PADDING_H = 10;

function isWideCodePoint(cp) {
  return (
    cp >= 0x1100 && cp <= 0x115f ||
    cp >= 0x2e80 && cp <= 0x303e ||
    cp >= 0x3041 && cp <= 0x33ff ||
    cp >= 0x3400 && cp <= 0x4dbf ||
    cp >= 0x4e00 && cp <= 0x9fff ||
    cp >= 0xac00 && cp <= 0xd7a3 ||
    cp >= 0xf900 && cp <= 0xfaff ||
    cp >= 0xfe10 && cp <= 0xfe6f ||
    cp >= 0xff01 && cp <= 0xff60 ||
    cp >= 0xffe0 && cp <= 0xffe6 ||
    cp >= 0x1f300
  );
}

function measureTextWidthEm(text) {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp === 0x20 || cp === 0x09) {
      width += 0.3;
    } else if (isWideCodePoint(cp)) {
      width += 1.05;
    } else {
      width += 0.6;
    }
  }
  return width;
}

function measureCell(cellNode, codeScale) {
  let maxLineEm = 0;
  let currentLineEm = 0;
  let hasUnmeasurable = false;

  const walk = node => {
    switch (node.type) {
      case 'LineBreak':
        maxLineEm = Math.max(maxLineEm, currentLineEm);
        currentLineEm = 0;
        return;
      case 'SoftBreak':
        currentLineEm += 0.3;
        return;
      case 'Text':
        if (node.content) {
          currentLineEm += measureTextWidthEm(node.content);
        }
        return;
      case 'Code':
        // Inline code renders at codeScale (typically 0.8) plus ~0.67em padding/border chrome.
        currentLineEm += 0.67;
        if (node.content !== undefined) {
          currentLineEm += measureTextWidthEm(node.content) * codeScale;
        } else {
          const before = currentLineEm;
          node.children?.forEach(walk);
          currentLineEm = before + (currentLineEm - before) * codeScale;
        }
        return;
      case 'Image':
        hasUnmeasurable = true;
        currentLineEm += 1.8;
        return;
      case 'LatexMathInline':
      case 'LatexMathDisplay':
        hasUnmeasurable = true;
        currentLineEm += 4;
        return;
      default:
        node.children?.forEach(walk);
        return;
    }
  };

  cellNode.children?.forEach(walk);
  maxLineEm = Math.max(maxLineEm, currentLineEm);
  return {
    maxLineEm,
    hasUnmeasurable
  };
}

function dampenColumnDemandEm(rawEm) {
  if (rawEm <= 9) return rawEm;
  return 9 + Math.pow(rawEm - 9, 0.78);
}

function resolveWrappingMinEm(maxEm, bodyDemandEm, colCount) {
  if (bodyDemandEm >= HEAVY_PROSE_DEMAND_EM) {
    return Math.min(maxEm, HEAVY_PROSE_MIN_EM);
  }
  const mediumCap = colCount <= 3 ? 9 : colCount === 4 ? 7 : 5.5;
  const scaled = Math.max(4.4, Math.min(bodyDemandEm * 0.68, mediumCap));
  return Math.min(maxEm, scaled);
}

function computeTableLayoutPlan(tableNode, style) {
  const tableStyle = style.table;
  const fontSize = Number.isFinite(tableStyle.fontSize) && tableStyle.fontSize > 0 ? tableStyle.fontSize : 14;
  const codeScale = Number.isFinite(style.code.fontSize) && style.code.fontSize > 0 ? style.code.fontSize / fontSize : Number.isFinite(style.code.fontScale) && style.code.fontScale > 0 ? style.code.fontScale : 1;

  const colMaxEm = [];
  const colHasUnmeasurable = [];
  const headerMaxEm = [];
  const headerHasUnmeasurable = [];
  const bodyMaxEm = [];
  const bodySumEm = [];
  const bodyCount = [];
  let colCount = 0;

  for (const section of tableNode.children ?? []) {
    if (section.type !== 'TableHead' && section.type !== 'TableBody') continue;
    const isSectionHead = section.type === 'TableHead';

    for (const row of section.children ?? []) {
      if (row.type !== 'TableRow') continue;
      const cells = row.children ?? [];
      colCount = Math.max(colCount, cells.length);

      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        const metrics = measureCell(cell, codeScale);
        const isHeader = isSectionHead || cell.type === 'TableHeaderCell';

        colMaxEm[i] = Math.max(colMaxEm[i] ?? 0, metrics.maxLineEm);
        if (metrics.hasUnmeasurable) {
          colHasUnmeasurable[i] = true;
        }
        if (isHeader) {
          headerMaxEm[i] = Math.max(headerMaxEm[i] ?? 0, metrics.maxLineEm);
          if (metrics.hasUnmeasurable) {
            headerHasUnmeasurable[i] = true;
          }
        } else {
          bodyMaxEm[i] = Math.max(bodyMaxEm[i] ?? 0, metrics.maxLineEm);
          bodySumEm[i] = (bodySumEm[i] ?? 0) + metrics.maxLineEm;
          bodyCount[i] = (bodyCount[i] ?? 0) + 1;
        }
      }
    }
  }

  if (colCount <= 1) return {
    columns: []
  };

  const cellPaddingHorizontal = colCount >= 5 ? Math.min(tableStyle.cellPaddingHorizontal, WIDE_TABLE_MAX_CELL_PADDING_H) : tableStyle.cellPaddingHorizontal;
  const cellPaddingHorizontalOverride = cellPaddingHorizontal !== tableStyle.cellPaddingHorizontal ? cellPaddingHorizontal : undefined;
  const hPad = cellPaddingHorizontal * 2 + tableStyle.borderWidth;

  const shortColNowrapEm = colCount <= 3 ? SHORT_COLUMN_NOWRAP_EM_COMPACT : SHORT_COLUMN_NOWRAP_EM_WIDE;
  const shortHeaderNowrapEm = colCount <= 3 ? SHORT_HEADER_NOWRAP_EM_COMPACT : SHORT_HEADER_NOWRAP_EM_WIDE;

  const columns = new Array(colCount);
  const wrapIndices = [];
  const noWrapIndices = [];
  const wrapWeights = new Array(colCount).fill(0);
  let noWrapEstPx = 0;

  for (let i = 0; i < colCount; i++) {
    const maxEm = colMaxEm[i] ?? 0;
    const hasUnmeasurable = colHasUnmeasurable[i] ?? false;
    const hdrMaxEm = headerMaxEm[i] ?? 0;
    const hdrHasUnmeasurable = headerHasUnmeasurable[i] ?? false;
    const bodyMax = bodyMaxEm[i] ?? 0;
    const count = bodyCount[i] ?? 0;
    const bodyMean = count > 0 ? (bodySumEm[i] ?? 0) / count : 0;

    const bodyNoWrap = !hasUnmeasurable && maxEm > 0 && maxEm <= shortColNowrapEm;
    const headerNoWrap = bodyNoWrap || !hdrHasUnmeasurable && hdrMaxEm > 0 && hdrMaxEm <= shortHeaderNowrapEm;

    if (bodyNoWrap) {
      noWrapIndices.push(i);
      noWrapEstPx += Math.ceil(maxEm * fontSize + hPad);
      columns[i] = {
        headerNoWrap: true,
        bodyNoWrap: true
      };
      continue;
    }

    const bodyDemandEm = bodyMax > 0 ? bodyMean * 0.45 + bodyMax * 0.55 : 0;
    const headerDemandEm = hdrMaxEm <= 5.5 ? hdrMaxEm : Math.min(hdrMaxEm, Math.max(bodyDemandEm, hdrMaxEm * 0.55));
    const rawDemandEm = Math.max(bodyDemandEm, headerDemandEm);

    let minWidth;
    if (maxEm > 0) {
      const minEm = resolveWrappingMinEm(maxEm, bodyDemandEm, colCount);
      minWidth = Math.ceil(minEm * fontSize + hPad);
    }

    if (rawDemandEm > 0) {
      wrapIndices.push(i);
      wrapWeights[i] = dampenColumnDemandEm(rawDemandEm);
    }

    columns[i] = {
      headerNoWrap,
      bodyNoWrap: false,
      minWidth
    };
  }

  // Only emit <colgroup> width hints when at least one wrapping column exists;
  // compact nowrap columns shrink tightly via 1% while wrapping columns split
  // the remaining budget proportionally to their content demand.
  if (wrapIndices.length > 0) {
    for (const i of noWrapIndices) {
      columns[i].colWidth = '1%';
    }

    let totalWeight = 0;
    for (const i of wrapIndices) {
      totalWeight += wrapWeights[i];
    }

    if (totalWeight > 0) {
      const wrapTotalRefPx = Math.max(wrapIndices.length * (hPad + fontSize * 6), REFERENCE_TABLE_WIDTH_PX - noWrapEstPx);
      const wrapTextBudgetPx = Math.max(wrapIndices.length * fontSize * 4, wrapTotalRefPx - wrapIndices.length * hPad);

      let sumTargetPx = 0;
      const targetPxByCol = new Map();
      for (const i of wrapIndices) {
        const targetPx = hPad + wrapTextBudgetPx * (wrapWeights[i] / totalWeight);
        targetPxByCol.set(i, targetPx);
        sumTargetPx += targetPx;
      }

      const remainingPct = Math.max(10, 100 - noWrapIndices.length);
      for (const i of wrapIndices) {
        const pct = targetPxByCol.get(i) / sumTargetPx * remainingPct;
        columns[i].colWidth = `${pct.toFixed(2)}%`;
      }
    }
  }

  return {
    columns,
    cellPaddingHorizontalOverride
  };
}

function resolveCellStyle(baseStyle, hint, isHeader, cellPaddingVertical, cellPaddingHorizontalOverride) {
  const nowrap = hint ? isHeader ? hint.headerNoWrap : hint.bodyNoWrap : false;
  const minWidth = hint?.minWidth;
  const balanceHeader = isHeader && !nowrap;
  if (!nowrap && !balanceHeader && minWidth === undefined && cellPaddingHorizontalOverride === undefined) {
    return baseStyle;
  }
  return {
    ...baseStyle,
    ...(cellPaddingHorizontalOverride !== undefined ? {
      padding: `${cellPaddingVertical}px ${cellPaddingHorizontalOverride}px`
    } : undefined),
    ...(nowrap ? {
      whiteSpace: 'nowrap'
    } : undefined),
    ...(balanceHeader ? {
      textWrap: 'balance'
    } : undefined),
    ...(minWidth !== undefined ? {
      minWidth
    } : undefined)
  };
}

function TableRenderer({
  node,
  style,
  styles,
  renderChildren
}) {
  const {
    columns,
    cellPaddingHorizontalOverride
  } = computeTableLayoutPlan(node, style);
  const hasColWidths = columns.some(column => column.colWidth !== undefined);
  return /*#__PURE__*/_jsx("div", {
    style: styles.tableWrapper,
    children: /*#__PURE__*/_jsxs("table", {
      style: styles.table,
      children: [hasColWidths ? /*#__PURE__*/_jsx("colgroup", {
        children: columns.map((column, colIndex) => /*#__PURE__*/_jsx("col", {
          style: column.colWidth !== undefined ? {
            width: column.colWidth
          } : undefined
        }, `col-${colIndex}`))
      }) : null, node.children?.map((sectionNode, sectionIndex) => {
        if (sectionNode.type === 'TableHead') {
          return /*#__PURE__*/_jsx("thead", {
            children: sectionNode.children?.map((rowNode, rowIndex) => /*#__PURE__*/_jsx("tr", {
              children: rowNode.children?.map((cellNode, colIndex) => {
                const align = cellNode.attributes?.align ?? 'default';
                const isHeaderCell = cellNode.type !== 'TableCell';
                const baseStyle = isHeaderCell ? styles.tableHeaderCell[align] : styles.tableCell[align];
                const cellStyle = resolveCellStyle(baseStyle, columns[colIndex], isHeaderCell, style.table.cellPaddingVertical, cellPaddingHorizontalOverride);
                return /*#__PURE__*/_jsx(isHeaderCell ? "th" : "td", {
                  style: cellStyle,
                  children: renderChildren(cellNode)
                }, `cell-${colIndex}`);
              })
            }, `row-${rowIndex}`))
          }, `head-${sectionIndex}`);
        }
        if (sectionNode.type === 'TableBody') {
          return /*#__PURE__*/_jsx("tbody", {
            children: sectionNode.children?.map((rowNode, rowIndex) => /*#__PURE__*/_jsx("tr", {
              style: tableBodyRowStyle(style, rowIndex),
              children: rowNode.children?.map((cellNode, colIndex) => {
                const align = cellNode.attributes?.align ?? 'default';
                const isHeaderCell = cellNode.type === 'TableHeaderCell';
                const baseStyle = isHeaderCell ? styles.tableHeaderCell[align] : styles.tableCell[align];
                const cellStyle = resolveCellStyle(baseStyle, columns[colIndex], isHeaderCell, style.table.cellPaddingVertical, cellPaddingHorizontalOverride);
                return /*#__PURE__*/_jsx(isHeaderCell ? "th" : "td", {
                  style: cellStyle,
                  children: renderChildren(cellNode)
                }, `cell-${colIndex}`);
              })
            }, `row-${rowIndex}`))
          }, `body-${sectionIndex}`);
        }
        return null;
      })]
    })
  });
}
function TableHeadRenderer({
  node,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("thead", {
    children: renderChildren(node)
  });
}

// Renders <tr> directly instead of delegating to TableRowRenderer because
// zebra-striping requires the row index, which renderChildren doesn't provide.
function TableBodyRenderer({
  node,
  style,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("tbody", {
    children: node.children?.map((rowNode, rowIndex) => /*#__PURE__*/_jsx("tr", {
      style: tableBodyRowStyle(style, rowIndex),
      children: renderChildren(rowNode)
    }, `row-${rowIndex}`))
  });
}
function TableRowRenderer({
  node,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("tr", {
    children: renderChildren(node)
  });
}
function TableHeaderCellRenderer({
  node,
  styles,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("th", {
    style: styles.tableHeaderCell[node.attributes?.align ?? 'default'],
    children: renderChildren(node)
  });
}
function TableCellRenderer({
  node,
  styles,
  renderChildren
}) {
  return /*#__PURE__*/_jsx("td", {
    style: styles.tableCell[node.attributes?.align ?? 'default'],
    children: renderChildren(node)
  });
}
export const tableRenderers = {
  Table: TableRenderer,
  TableHead: TableHeadRenderer,
  TableBody: TableBodyRenderer,
  TableRow: TableRowRenderer,
  TableHeaderCell: TableHeaderCellRenderer,
  TableCell: TableCellRenderer
};
//# sourceMappingURL=TableRenderers.js.map
