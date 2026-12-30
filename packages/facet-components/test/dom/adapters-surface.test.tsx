import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { ChatSurface, type ChatSurfaceItem } from "../../src/chat/index";
import { Markdown } from "../../src/adapters/markdown/index";

describe("ChatSurface", () => {
  test("groups consecutive tool calls into one collapsed trace with error status first", () => {
    const items: ChatSurfaceItem[] = [
      { kind: "text", text: "先查两件事" },
      { kind: "tool-call", id: "a", name: "ability.search", status: "done" },
      { kind: "tool-call", id: "b", name: "ability.run", status: "error" },
      { kind: "text", text: "结果出来了" },
    ];
    render(<ChatSurface items={items} />);
    const groups = screen.getAllByTestId("facet-chat-tool-group");
    expect(groups).toHaveLength(1);
    expect(groups[0].getAttribute("data-status")).toBe("error");
    expect(groups[0].hasAttribute("open")).toBe(false);
    expect(screen.getByTestId("facet-chat-tool-group-summary").textContent).toContain("2 次工具调用");
    expect(screen.getAllByTestId("facet-chat-tool-call")).toHaveLength(2);
    expect(screen.getByText("先查两件事")).toBeTruthy();
    expect(screen.getByText("结果出来了")).toBeTruthy();
  });

  test("a single tool call stays an ungrouped row", () => {
    render(<ChatSurface items={[{ kind: "tool-call", name: "chart.render", status: "running" }]} />);
    expect(screen.queryByTestId("facet-chat-tool-group")).toBeNull();
    const row = screen.getByTestId("facet-chat-tool-call");
    expect(row.getAttribute("data-status")).toBe("running");
    expect(row.textContent).toContain("chart.render");
  });

  test("approval card locks after the first terminal answer and reports once", () => {
    const onAnswer = vi.fn();
    render(
      <ChatSurface
        items={[{ kind: "approval", id: "inv-1", title: "执行 bench.run？", detail: "会写入 3 条记录" }]}
        onApprovalAnswer={onAnswer}
      />
    );
    const card = screen.getByTestId("facet-chat-approval");
    expect(card.getAttribute("data-state")).toBe("pending");
    const approve = screen.getByTestId("facet-chat-approval-approve");
    fireEvent.click(approve);
    fireEvent.click(approve); // same tick: contract rejects the second answer
    expect(card.getAttribute("data-state")).toBe("approved");
    expect(card.textContent).toContain("已确认");
    expect(screen.queryByTestId("facet-chat-approval-approve")).toBeNull();
    expect(screen.queryByTestId("facet-chat-approval-deny")).toBeNull();
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer).toHaveBeenCalledWith("inv-1", "approved");
  });

  test("deny answers once and surfaces errors as alerts", () => {
    const onAnswer = vi.fn();
    render(
      <ChatSurface
        items={[
          { kind: "approval", id: "inv-2", title: "删除缓存？" },
          { kind: "error", message: "模型超时" },
        ]}
        onApprovalAnswer={onAnswer}
      />
    );
    fireEvent.click(screen.getByTestId("facet-chat-approval-deny"));
    expect(screen.getByTestId("facet-chat-approval").getAttribute("data-state")).toBe("denied");
    expect(onAnswer).toHaveBeenCalledWith("inv-2", "denied");
    const alert = screen.getByTestId("facet-chat-error");
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("模型超时");
  });

  test("empty conversation and token-only styling", () => {
    const { container } = render(<ChatSurface items={[]} />);
    expect(screen.getByTestId("facet-chat-empty").textContent).toBeTruthy();
    expect(container.querySelector('[data-chat-surface="empty"]')).toBeTruthy();

    const { container: filled } = render(
      <ChatSurface items={[{ kind: "approval", id: "inv-3", title: "继续？" }]} />
    );
    const card = filled.querySelector('[data-testid="facet-chat-approval"]') as HTMLElement;
    expect(card.getAttribute("style")).toContain("--fc-color-border");
    expect(card.getAttribute("style")).not.toMatch(/#[0-9a-f]{3,8}/i);
  });
});

describe("Markdown adapter", () => {
  test("renders markdown without requiring plugins and keeps raw HTML as text", () => {
    render(<Markdown text={"# 标题\n\n**加粗** <script>alert(1)</script>"} />);
    expect(screen.getByText("标题").tagName).toBe("H1");
    expect(screen.getByText("加粗").tagName).toBe("STRONG");
    expect(document.querySelector("script")).toBeNull();
  });

  test("host components override renderers", () => {
    render(
      <Markdown
        text={"[链接](https://example.com)"}
        components={{
          a: ({ href, children }) => (
            <a data-testid="custom-link" href={href}>
              {children}
            </a>
          ),
        }}
      />
    );
    const link = screen.getByTestId("custom-link");
    expect(link.textContent).toBe("链接");
    expect(link.getAttribute("href")).toBe("https://example.com");
  });
});
