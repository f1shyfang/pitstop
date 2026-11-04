// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Modal } from "./ui";

afterEach(cleanup);
it("only the topmost modal handles Escape and traps keyboard focus", () => {
  const closeParent = vi.fn();
  const closeChild = vi.fn();
  render(
    <Modal title="Creative" onClose={closeParent}>
      <button type="button">Parent control</button>
      <Modal title="Schedule" onClose={closeChild}>
        <button type="button">Child first</button>
        <button type="button">Child last</button>
      </Modal>
    </Modal>,
  );
  screen.getByRole("button", { name: "Child last" }).focus();
  fireEvent.keyDown(document, { key: "Tab" });
  expect(document.activeElement).toBe(
    screen.getAllByRole("button", { name: /^Close$/ })[1],
  );
  fireEvent.keyDown(document, { key: "Escape" });
  expect(closeChild).toHaveBeenCalledTimes(1);
  expect(closeParent).not.toHaveBeenCalled();
});
