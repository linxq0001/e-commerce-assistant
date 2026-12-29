import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ConfirmDialogProvider } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

describe("shadcn/ui form and confirm primitives", () => {
  test("renders Input, Textarea, and Label with data-slot and warm tokens", () => {
    const html = renderToStaticMarkup(
      <ConfirmDialogProvider>
        <Label htmlFor="code">货号</Label>
        <Input id="code" placeholder="输入货号" />
        <Textarea id="note" placeholder="备注" />
      </ConfirmDialogProvider>,
    );

    expect(html).toContain('data-slot="label"');
    expect(html).toContain('data-slot="input"');
    expect(html).toContain('data-slot="textarea"');
    expect(html).not.toMatch(/#[0-9a-f]{6}/i);
  });
});
