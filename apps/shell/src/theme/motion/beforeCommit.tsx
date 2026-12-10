import { Component, type ReactNode } from "react";

/**
 * Runs `take` just before React changes the page, on every commit of what it wraps: where a reorder or a carry needs
 * to know where something sat (or showed, a slide under way included) before the commit that moves it. Only a class
 * component can read the page at that moment (React's `getSnapshotBeforeUpdate`): by a layout effect, the page has
 * changed, and what the commit took away is gone.
 */
export class BeforeCommit extends Component<{ take: () => void; children: ReactNode }> {
  getSnapshotBeforeUpdate(): null {
    this.props.take();
    return null;
  }

  // React asks for this alongside getSnapshotBeforeUpdate; what `take` read is already kept where it put it.
  componentDidUpdate(): void {}

  render(): ReactNode {
    return this.props.children;
  }
}
