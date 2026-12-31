import { describe, expect, it, vi } from "vitest";
import { confirmShopmellBinding } from "../../src/logistics/browser-automation.js";

describe("ShopMell binding confirmation", () => {
  it("activates the button directly once even when scrolling shifts the dialog", () => {
    const click = vi.fn();
    const selected = { getAttribute: () => "pink_41" };
    const dialog = { querySelector: () => selected };
    const button = { click, closest: () => dialog } as unknown as HTMLButtonElement;

    confirmShopmellBinding(button, "pink_41");
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("does not submit if another SKU is selected", () => {
    const click = vi.fn();
    const selected = { getAttribute: () => "black_41" };
    const dialog = { querySelector: () => selected };
    const button = { click, closest: () => dialog } as unknown as HTMLButtonElement;

    expect(() => confirmShopmellBinding(button, "pink_41")).toThrow("pink_41");
    expect(click).not.toHaveBeenCalled();
  });
});
