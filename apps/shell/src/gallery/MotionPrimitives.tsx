// The motion module's three primitives in the gallery (docs/design/DESIGN.md, Motion): presence, size ease and
// reorder, each set off as its scene is drawn and held a quarter of the way, so a screenshot shows it part-way and a
// check can read it. With reduced motion each starts nothing, and its scene shows where it ends.

import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { type Exit, type Place, Presence, SizeEase, holdPartWay, placesOf, rearrange, usePresence } from "../theme/motion";
import "./MotionPrimitives.css";

/** How far through its motion each scene is held. */
const HELD = 1 / 4;

/**
 * A scene drawn once as it was, then at once as it becomes, which sets off its motion; then held part-way. `before`
 * runs just before the change, for a motion that needs to know where things were (reorder).
 */
function Scene({ draw, before, after }: { draw: (changed: boolean) => ReactNode; before?: (stage: HTMLElement) => void; after?: (stage: HTMLElement) => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [changed, setChanged] = useState(false);
  useLayoutEffect(() => {
    if (stage.current) before?.(stage.current);
    setChanged(true);
    // Once, as the scene is drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useLayoutEffect(() => {
    if (!changed || !stage.current) return;
    after?.(stage.current);
    // The primitives drawn inside have started their motions in their own layout effects, which run first.
    holdPartWay(stage.current, HELD);
    // Once, as it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changed]);
  return (
    <div ref={stage} className="motion-scene">
      {draw(changed)}
    </div>
  );
}

/** A note that leaves by `exit` once the scene changes. */
function Leaving({ exit }: { exit: Exit }) {
  return <Scene draw={(changed) => <Note text={changed ? undefined : "Claude Code isn't signed in."} exit={exit} />} />;
}

function Note({ text, exit }: { text: string | undefined; exit: Exit }) {
  const { shown, ref } = usePresence(text, exit);
  return (
    <div className="motion-scene-slot">
      {shown === undefined ? null : (
        <p ref={ref} className="motion-scene-note">
          {shown}
        </p>
      )}
    </div>
  );
}

/** Words that change once the scene changes: the old ones fade out as the new ones are drawn in the same place. */
function Crossfade() {
  const exit: Exit = { motion: "fade", duration: "--motion-quick" };
  return (
    <Scene
      draw={(changed) => {
        const words = changed ? "Waiting for the browser…" : "Sign in to Claude Code";
        return (
          <div className="motion-scene-crossfade">
            <Presence exit={exit}>
              <span key={words} className="motion-scene-words">
                {words}
              </span>
            </Presence>
          </div>
        );
      }}
    />
  );
}

/** A region whose contents change once the scene changes, easing to its new size on `axis`. */
function Resizing({ axis }: { axis: "height" | "width" }) {
  return <Scene draw={(changed) => <Region axis={axis} grown={axis === "height" ? changed : !changed} />} />;
}

function Region({ axis, grown }: { axis: "height" | "width"; grown: boolean }) {
  const region = useRef<HTMLDivElement>(null);
  const ease = useRef(new SizeEase(axis)).current;
  const drawn = useRef(grown);
  useLayoutEffect(() => {
    if (!region.current) return;
    if (drawn.current === grown) ease.hold(region.current);
    else ease.change(region.current);
    drawn.current = grown;
  });
  return (
    <div ref={region} className="motion-scene-region" data-axis={axis}>
      <p className="motion-scene-line">Reading the record</p>
      {grown && <p className="motion-scene-line">Copying two attachments</p>}
      {grown && <p className="motion-scene-line">Starting Claude Code</p>}
    </div>
  );
}

/**
 * Tiles that change places once the scene changes: each slides from where it was, one taken away fades out there, and
 * one the change brings fades in at its place.
 */
function Reordering() {
  const places = useRef<Map<string, Place>>(undefined);
  const titles = ["Fix the flaky reconnect test", "Port the runner", "Try the new parser", "Retire the old notes", "Sketch the release notes"];
  return (
    <Scene
      before={(stage) => (places.current = placesOf(stage.querySelector<HTMLElement>(".motion-scene-tiles")!))}
      after={(stage) => places.current && rearrange(stage.querySelector<HTMLElement>(".motion-scene-tiles")!, places.current)}
      draw={(changed) => (
        <ul className="motion-scene-tiles">
          {(changed ? [titles[2]!, titles[0]!, titles[4]!, titles[3]!] : titles.slice(0, 4)).map((title) => (
            <li key={title} data-slide={title} className="motion-scene-tile">
              {title}
            </li>
          ))}
        </ul>
      )}
    />
  );
}

/** The gallery's scenes of the three primitives. */
export const motionPrimitives: [string, ReactNode][] = [
  ["Presence: a note fading out, held a quarter of the way", <Leaving exit={{ motion: "fade", duration: "--motion-settle" }} />],
  ["Presence: a note arriving back the way it came, held a quarter of the way", <Leaving exit={{ motion: "arrive", from: "below", duration: "--motion-settle" }} />],
  ["Presence: words crossfading, held a quarter of the way", <Crossfade />],
  ["Size ease: a region growing, held a quarter of the way", <Resizing axis="height" />],
  ["Size ease: a region narrowing, held a quarter of the way", <Resizing axis="width" />],
  ["Reorder: tiles sliding to new places, one fading out where it sat and one fading in, held a quarter of the way", <Reordering />],
];
