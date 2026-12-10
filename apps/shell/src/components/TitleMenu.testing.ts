// For tests of the window: reaching an item of the title bar's File or View menu as a person does, with the pointer.

import { fireEvent, screen, within } from "@testing-library/react";

/** The title bar's Menu button. */
export const titleMenuButton = () => within(document.querySelector<HTMLElement>(".title-bar")!).getByRole("button", { name: "Menu" });

/** Opens the title bar's menu with the Menu button, then File or View, and returns its item labelled `name`. */
export function titleMenuItem(menu: "File" | "View", name: string): HTMLElement {
  fireEvent.click(titleMenuButton(), { detail: 1 });
  fireEvent.click(screen.getByRole("menuitem", { name: menu }));
  const found = [...screen.getByRole("menu", { name: menu }).querySelectorAll<HTMLElement>(":scope > li > [role^=menuitem]")].find(
    (el) => el.querySelector(".menu-label")?.textContent === name,
  );
  if (!found) throw new Error(`no item ${name} in the title bar's ${menu} menu`);
  return found;
}
