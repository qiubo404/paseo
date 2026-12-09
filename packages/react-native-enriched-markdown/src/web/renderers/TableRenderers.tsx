import type { CSSProperties } from 'react';
import type { MarkdownStyleInternal } from '../../types/MarkdownStyleInternal';
import type { ASTNode, RendererProps, RendererMap } from '../types';
import { tableBodyRowStyle } from '../styles';

const SHORT_COLUMN_NOWRAP_EM = 8.5;
const SHORT_HEADER_NOWRAP_EM = 8.5;
const WRAPPING_COLUMN_MIN_EM = 10;

interface CellMetrics {
  maxLineEm: number;
  hasUnmeasurable: boolean;
}

interface ColumnHint {
  headerNoWrap: boolean;
  bodyNoWrap: boolean;
  minWidth?: number;
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    cp >= 0x1f300
  );
}

function measureTextWidthEm(text: string): number {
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

function measureCell(cellNode: ASTNode): CellMetrics {
  let maxLineEm = 0;
  let currentLineEm = 0;
  let hasUnmeasurable = false;

  const walk = (node: ASTNode): void => {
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
        // Inline code adds horizontal padding and border chrome (~0.7em).
        currentLineEm += 0.7;
        if (node.content !== undefined) {
          currentLineEm += measureTextWidthEm(node.content);
        } else {
          node.children?.forEach(walk);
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
  return { maxLineEm, hasUnmeasurable };
}

function computeTableColumnHints(
  tableNode: ASTNode,
  tableStyle: MarkdownStyleInternal['table']
): ColumnHint[] {
  const colMaxEm: number[] = [];
  const colHasUnmeasurable: boolean[] = [];
  const headerMaxEm: number[] = [];
  const headerHasUnmeasurable: boolean[] = [];
  let colCount = 0;

  for (const section of tableNode.children ?? []) {
    if (section.type !== 'TableHead' && section.type !== 'TableBody') continue;
    const isSectionHead = section.type === 'TableHead';

    for (const row of section.children ?? []) {
      if (row.type !== 'TableRow') continue;
      const cells = row.children ?? [];
      colCount = Math.max(colCount, cells.length);

      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i]!;
        const metrics = measureCell(cell);
        colMaxEm[i] = Math.max(colMaxEm[i] ?? 0, metrics.maxLineEm);
        if (metrics.hasUnmeasurable) {
          colHasUnmeasurable[i] = true;
        }
        if (isSectionHead || cell.type === 'TableHeaderCell') {
          headerMaxEm[i] = Math.max(headerMaxEm[i] ?? 0, metrics.maxLineEm);
          if (metrics.hasUnmeasurable) {
            headerHasUnmeasurable[i] = true;
          }
        }
      }
    }
  }

  if (colCount <= 1) return [];

  const fontSize =
    Number.isFinite(tableStyle.fontSize) && tableStyle.fontSize > 0
      ? tableStyle.fontSize
      : 14;
  const hPad = tableStyle.cellPaddingHorizontal * 2 + tableStyle.borderWidth;

  const hints: ColumnHint[] = new Array(colCount);
  for (let i = 0; i < colCount; i++) {
    const maxEm = colMaxEm[i] ?? 0;
    const hasUnmeasurable = colHasUnmeasurable[i] ?? false;
    const hdrMaxEm = headerMaxEm[i] ?? 0;
    const hdrHasUnmeasurable = headerHasUnmeasurable[i] ?? false;

    const nowrap =
      !hasUnmeasurable && maxEm > 0 && maxEm <= SHORT_COLUMN_NOWRAP_EM;
    const headerNoWrap =
      nowrap ||
      (!hdrHasUnmeasurable &&
        hdrMaxEm > 0 &&
        hdrMaxEm <= SHORT_HEADER_NOWRAP_EM);
    const minWidth =
      !nowrap && maxEm > 0
        ? Math.ceil(Math.min(maxEm, WRAPPING_COLUMN_MIN_EM) * fontSize + hPad)
        : undefined;

    hints[i] = {
      headerNoWrap,
      bodyNoWrap: nowrap,
      minWidth,
    };
  }

  return hints;
}

function resolveCellStyle(
  baseStyle: CSSProperties,
  hint: ColumnHint | undefined,
  isHeader: boolean
): CSSProperties {
  if (!hint) return baseStyle;
  const nowrap = isHeader ? hint.headerNoWrap : hint.bodyNoWrap;
  if (!nowrap && hint.minWidth === undefined) return baseStyle;
  return {
    ...baseStyle,
    ...(nowrap ? { whiteSpace: 'nowrap' } : undefined),
    ...(hint.minWidth !== undefined ? { minWidth: hint.minWidth } : undefined),
  };
}

function TableRenderer({ node, style, styles, renderChildren }: RendererProps) {
  const columnHints = computeTableColumnHints(node, style.table);

  return (
    <div style={styles.tableWrapper}>
      <table style={styles.table}>
        {node.children?.map((sectionNode, sectionIndex) => {
          if (sectionNode.type === 'TableHead') {
            return (
              <thead key={`head-${sectionIndex}`}>
                {sectionNode.children?.map((rowNode, rowIndex) => (
                  <tr key={`row-${rowIndex}`}>
                    {rowNode.children?.map((cellNode, colIndex) => {
                      const align = cellNode.attributes?.align ?? 'default';
                      const isHeaderCell = cellNode.type !== 'TableCell';
                      const baseStyle = isHeaderCell
                        ? styles.tableHeaderCell[align]
                        : styles.tableCell[align];
                      const cellStyle = resolveCellStyle(
                        baseStyle,
                        columnHints[colIndex],
                        isHeaderCell
                      );
                      return isHeaderCell ? (
                        <th key={`cell-${colIndex}`} style={cellStyle}>
                          {renderChildren(cellNode)}
                        </th>
                      ) : (
                        <td key={`cell-${colIndex}`} style={cellStyle}>
                          {renderChildren(cellNode)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </thead>
            );
          }

          if (sectionNode.type === 'TableBody') {
            return (
              <tbody key={`body-${sectionIndex}`}>
                {sectionNode.children?.map((rowNode, rowIndex) => (
                  <tr
                    key={`row-${rowIndex}`}
                    style={tableBodyRowStyle(style, rowIndex)}
                  >
                    {rowNode.children?.map((cellNode, colIndex) => {
                      const align = cellNode.attributes?.align ?? 'default';
                      const isHeaderCell = cellNode.type === 'TableHeaderCell';
                      const baseStyle = isHeaderCell
                        ? styles.tableHeaderCell[align]
                        : styles.tableCell[align];
                      const cellStyle = resolveCellStyle(
                        baseStyle,
                        columnHints[colIndex],
                        isHeaderCell
                      );
                      return isHeaderCell ? (
                        <th key={`cell-${colIndex}`} style={cellStyle}>
                          {renderChildren(cellNode)}
                        </th>
                      ) : (
                        <td key={`cell-${colIndex}`} style={cellStyle}>
                          {renderChildren(cellNode)}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            );
          }

          return null;
        })}
      </table>
    </div>
  );
}

function TableHeadRenderer({ node, renderChildren }: RendererProps) {
  return <thead>{renderChildren(node)}</thead>;
}

// Renders <tr> directly instead of delegating to TableRowRenderer because
// zebra-striping requires the row index, which renderChildren doesn't provide.
function TableBodyRenderer({ node, style, renderChildren }: RendererProps) {
  return (
    <tbody>
      {node.children?.map((rowNode, rowIndex) => (
        <tr key={`row-${rowIndex}`} style={tableBodyRowStyle(style, rowIndex)}>
          {renderChildren(rowNode)}
        </tr>
      ))}
    </tbody>
  );
}

function TableRowRenderer({ node, renderChildren }: RendererProps) {
  return <tr>{renderChildren(node)}</tr>;
}

function TableHeaderCellRenderer({
  node,
  styles,
  renderChildren,
}: RendererProps) {
  return (
    <th style={styles.tableHeaderCell[node.attributes?.align ?? 'default']}>
      {renderChildren(node)}
    </th>
  );
}

function TableCellRenderer({ node, styles, renderChildren }: RendererProps) {
  return (
    <td style={styles.tableCell[node.attributes?.align ?? 'default']}>
      {renderChildren(node)}
    </td>
  );
}

export const tableRenderers: RendererMap = {
  Table: TableRenderer,
  TableHead: TableHeadRenderer,
  TableBody: TableBodyRenderer,
  TableRow: TableRowRenderer,
  TableHeaderCell: TableHeaderCellRenderer,
  TableCell: TableCellRenderer,
};
