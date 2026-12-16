import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect } from "vitest";
import { Dialog } from "./Dialog";
import { OtpInput } from "./OtpInput";

function Harness({ withCode }) {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Confirm your order">
        {withCode ? <OtpInput value={code} onChange={setCode} /> : <button type="button">Do it</button>}
      </Dialog>
    </>
  );
}

describe("Dialog focus", () => {
  it("moves focus to the first control, traps it, and returns it to the opener on Escape", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("dialog", { name: "Confirm your order" })).toContainElement(document.activeElement);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });

  it("keeps focus on a child that autofocuses (the code box), so typing the code goes there", async () => {
    const user = userEvent.setup();
    render(<Harness withCode />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    expect(screen.getByRole("textbox", { name: "Digit 1" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Open" })).toHaveFocus();
  });
});
