import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { EnrichedMarkdownText, preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { darkTheme } from "@/styles/theme";
import { WEB_RENDERERS } from "./renderers.web";
import { prepareMarkdownSource } from "./source";
import { createMarkdownStyles } from "./styles";

const MD4C_FLAGS = { latexMath: true, hardSoftBreaks: true, admonitions: true };
const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

let root: Root;
let host: HTMLDivElement;

function renderTableMarkdown(markdown: string, widthPx: number): HTMLDivElement {
  const container = document.createElement("div");
  container.style.width = `${widthPx}px`;
  container.style.background = darkTheme.colors.surface0;
  host.append(container);

  const prepared = prepareMarkdownSource(markdown, undefined, { supportsSvg: true });
  const { markdownStyle, selectionColor, containerStyle } = createMarkdownStyles(darkTheme, {
    blockGap: 16,
  });

  const subRoot = createRoot(container);
  flushSync(() => {
    subRoot.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>
            <EnrichedMarkdownText
              markdown={prepared.render()}
              markdownStyle={markdownStyle}
              selectionColor={selectionColor}
              containerStyle={containerStyle}
              flavor="github"
              md4cFlags={MD4C_FLAGS}
              linkRecognition={prepared.linkRecognition}
              enableTaskListItemToggle={false}
              enableLinkPreview={false}
              enableBlockContextMenu={false}
              renderers={WEB_RENDERERS}
            />
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });

  // Track unmount on host cleanup by overriding root when single-mount helper is used.
  cleanups.push(() => flushSync(() => subRoot.unmount()));
  return container;
}

let cleanups: Array<() => void> = [];

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  cleanups = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  for (const cleanup of cleanups) {
    cleanup();
  }
  cleanups = [];
  flushSync(() => root.unmount());
  host.remove();
});

function getCellTextMetrics(element: Element): { lineCount: number; height: number } {
  const range = document.createRange();
  range.selectNodeContents(element);
  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 && rect.height > 0,
  );
  const lineTops: number[] = [];
  for (const rect of rects) {
    if (!lineTops.some((top) => Math.abs(top - rect.top) < 4)) {
      lineTops.push(rect.top);
    }
  }
  return { lineCount: lineTops.length, height: range.getBoundingClientRect().height };
}

const USER_REPORT_TABLE = [
  "| 检查项 | 实测结果 | 相比 Mac mini 的优势 |",
  "| --- | --- | --- |",
  "| 系统与硬件 | Ubuntu 24.04.5 LTS（`x86_64`），12 核，30 GiB 内存（可用 26 GiB，负载 `0.00`） | 无 macOS TCC 授权弹窗，发版不再卡死 |",
  "| 存储空间 | 内置 `1.9T` NVMe SSD（`ext4`），可用 `1.6T` | 告别 228G 主盘与 USB 外接盘 `/Volumes/acer` |",
  "| 无人值守 | 已启用 `systemd` / `autossh` / 隧道与远程保活服务，断网自动重连且无需人工介入即可恢复全部后台任务 | 重启后无需桌面登录 |",
].join("\n");

describe("web Markdown table layout", () => {
  it("keeps short Chinese columns on a single line and prevents awkward link wraps at 740px", () => {
    const container = renderTableMarkdown(USER_REPORT_TABLE, 740);
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    const wrapper = table!.parentElement as HTMLElement;

    const lineHeight = Math.round(darkTheme.fontSize.content * 1.4);

    const headerCells = Array.from(table!.querySelectorAll("thead th"));
    expect(headerCells).toHaveLength(3);
    expect(getCellTextMetrics(headerCells[0]!).lineCount).toBe(1);
    expect(headerCells[0]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(88);

    const bodyRows = Array.from(table!.querySelectorAll("tbody tr"));
    expect(bodyRows).toHaveLength(3);
    for (const row of bodyRows) {
      const cells = Array.from(row.querySelectorAll("td"));
      expect(getCellTextMetrics(cells[0]!).lineCount).toBe(1);
      expect(cells[0]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(88);
      expect(getComputedStyle(cells[0]!).verticalAlign).toBe("top");
      expect(getComputedStyle(cells[1]!).verticalAlign).toBe("top");
      expect(getComputedStyle(cells[2]!).verticalAlign).toBe("top");
    }

    expect(headerCells[2]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(170);
    const link = Array.from(table!.querySelectorAll("a")).find((el) =>
      el.textContent?.includes("/Volumes/acer"),
    );
    expect(link).toBeDefined();
    expect(getCellTextMetrics(link!).lineCount).toBe(1);
    expect(link!.getBoundingClientRect().height).toBeLessThan(lineHeight * 1.6);

    expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth + 1);
  });

  it("scrolls horizontally at 360px instead of crushing short Chinese columns vertically", () => {
    const container = renderTableMarkdown(USER_REPORT_TABLE, 360);
    const table = container.querySelector("table")!;
    const wrapper = table.parentElement as HTMLElement;

    expect(wrapper.getBoundingClientRect().width).toBeLessThanOrEqual(361);
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);

    const firstColCells = table.querySelectorAll("thead th:first-child, tbody td:first-child");
    for (const cell of firstColCells) {
      expect(getCellTextMetrics(cell).lineCount).toBe(1);
    }
  });

  it("keeps ultra-short index and status columns compact without bloating", () => {
    const markdown = [
      "| # | 文件 | 变更说明 | 状态 |",
      "| --- | --- | --- | --- |",
      "| 1 | `packages/app/src/components/markdown/styles.ts` | 调整表格单元格默认样式与边框处理逻辑，避免小列被挤压 | 通过 |",
      "| 2 | `packages/app/src/components/markdown/renderer.tsx` | 保持流式输出稳定并补充浏览器渲染回归测试用例 | 通过 |",
    ].join("\n");

    const container = renderTableMarkdown(markdown, 740);
    const headers = Array.from(container.querySelectorAll("thead th"));

    expect(headers[0]!.getBoundingClientRect().width).toBeLessThan(70);
    expect(getCellTextMetrics(headers[0]!).lineCount).toBe(1);
    expect(headers[3]!.getBoundingClientRect().width).toBeLessThan(85);
    expect(getCellTextMetrics(headers[3]!).lineCount).toBe(1);
  });

  it("keeps short columns single-line and scrolls wide 6-column tables inside a 500px container", () => {
    const markdown = [
      "| 模块名称 | 状态 | 负责人 | 优先级 | 耗时 | 详细说明 |",
      "| --- | --- | --- | --- | --- | --- |",
      "| 构建速度 | 通过 | 张三 | 高 | 12s | 完成所有工作区包编译与资源预压缩检查，未发现异常回归 |",
      "| 表格排版 | 通过 | 李四 | 高 | 15s | 验证中文短列保持单行显示，宽表格触发横向滚动且不溢出容器 |",
    ].join("\n");

    const container = renderTableMarkdown(markdown, 500);
    const table = container.querySelector("table")!;
    const wrapper = table.parentElement as HTMLElement;

    expect(wrapper.getBoundingClientRect().width).toBeLessThanOrEqual(501);
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);

    const rows = Array.from(table.querySelectorAll("tbody tr"));
    for (const row of rows) {
      const cells = Array.from(row.querySelectorAll("td"));
      for (let i = 0; i < 5; i++) {
        expect(getCellTextMetrics(cells[i]!).lineCount).toBe(1);
      }
    }
  });

  it("still allows explicit <br> line breaks inside a short column", () => {
    const markdown = [
      "| 标签 | 详细内容 |",
      "| --- | --- |",
      "| 第一行<br>第二行 | 这是一段用于测试显式换行不会被禁止的较长中文说明文本内容 |",
    ].join("\n");

    const container = renderTableMarkdown(markdown, 640);
    const cell = container.querySelector("tbody td:first-child")!;
    const lineHeight = Math.round(darkTheme.fontSize.content * 1.4);

    expect(cell.querySelector("br")).not.toBeNull();
    expect(getCellTextMetrics(cell).lineCount).toBe(2);
    expect(getCellTextMetrics(cell).height).toBeGreaterThanOrEqual(lineHeight * 1.8);
  });

  it("wraps long text cleanly in a single-column table without horizontal overflow", () => {
    const markdown = [
      "| 说明 |",
      "| --- |",
      "| 这是一段单列表格里的超长连续中文说明文本内容，应当在窄容器中正常换行而不产生横向滚动条 |",
    ].join("\n");

    const container = renderTableMarkdown(markdown, 220);
    const table = container.querySelector("table")!;
    const wrapper = table.parentElement as HTMLElement;

    expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth + 1);
  });

  it("allocates widths proportionally on a 5-column Chinese dashboard table without horizontal overflow at desktop widths", () => {
    const dashboardTable = [
      "| 应用（工程标识） | 服务号 / 关联状态 | 累计发文（1月/2月） | 当月累计 UV（昨日 / 7日） | 相对 11 月进度 & 风险评估 |",
      "| --- | --- | --- | ---: | --- |",
      "| **AI图片生成器**（`tpsc_atomic`，★ 首批试点） | 审核中 / 未关联（0 元基础版） | `0/100` · `0/200` | `5,138`（`427` / `3,184`） | 达 11 月 `43.0%`（领先时间进度 `+2.4pct`；外推全月约 `12.6k`，低于 1 月目标 `≥13,142` / 2 月 `≥14,336`，存在落后风险） |",
      "| 黄金实时金价（`jjhq_atomic`） | 暂不开通（实查 0 个） | 暂缓 | `290,964`（`49,175` / `193,151`） | 体量强劲（10 月 `202,610`），无落后风险 |",
      "| AI发型设计师（`fxsj_atomic`） | 暂不开通（实查 0 个） | 暂缓 | `31,877`（`2,206` / `17,062`） | 达 11 月 `63.0%`（大幅领先 `+22.4pct`，1 月目标 `≥55,663`） |",
      "| 五行穿衣颜色搭配（`wxcy2_atomic`） | 暂不开通（实查 0 个） | 暂缓 | `1,415`（`591` / `1,219`） | 达 11 月 `79.3%`（领先 `+38.7pct`，但自然拉新偏缓，1 月目标 `≥2,000` / 2 月 `≥3,000` 仍需持续导流） |",
    ].join("\n");

    for (const widthPx of [740, 820]) {
      const container = renderTableMarkdown(dashboardTable, widthPx);
      const table = container.querySelector("table")!;
      const wrapper = table.parentElement as HTMLElement;
      const headers = Array.from(table.querySelectorAll("thead th"));
      const widths = headers.map((header) => header.getBoundingClientRect().width);

      // Must fit completely inside desktop chat width with zero horizontal scrollbar.
      expect(wrapper.scrollWidth).toBeLessThanOrEqual(wrapper.clientWidth + 1);
      // Sparse short-body column ("累计发文") must stay compact instead of bloating to ~175px.
      expect(widths[2]!).toBeLessThan(125);
      // Heavy prose column ("相对 11 月进度 & 风险评估") must receive significantly more width than sparse/medium columns.
      expect(widths[4]!).toBeGreaterThan(widths[2]! * 1.9);
      expect(widths[4]!).toBeGreaterThanOrEqual(215);
    }

    // At narrow mobile widths (360px), the 5-column table still scrolls instead of crushing columns into single-character strips.
    const narrowContainer = renderTableMarkdown(dashboardTable, 360);
    const narrowTable = narrowContainer.querySelector("table")!;
    const narrowWrapper = narrowTable.parentElement as HTMLElement;
    expect(narrowWrapper.getBoundingClientRect().width).toBeLessThanOrEqual(361);
    expect(narrowWrapper.scrollWidth).toBeGreaterThan(narrowWrapper.clientWidth);
  });
});
