// An image as itself, as a user's message shows one it carries and a tool's card shows one its result carries
// (FLOW-SEND-MESSAGE-R11, FLOW-CO-WORK-R03; DESIGN.md, Layout).

import { Image } from "lucide-react";
import { type CSSProperties, useMemo, useState } from "react";
import { t } from "../catalog";
import { imageSize } from "../session/imageSize";
import { AttachmentChip } from "./AttachmentChip";
import { Icon } from "./Icon";
import "./AttachedImage.css";

/**
 * An image as itself, named by `label`: "Attached image" in a message, by its tool on a tool's card (DESIGN.md,
 * Layout). Its place takes its final size at once, from the width and height its own header states (turned upright),
 * capped at size-attachment-image with its proportions kept, and is material-tile until the image is drawn, which then
 * fades in, so nothing around it moves. An image that fails to draw after its place is set keeps that place and shows
 * the image icon and its name in it. One of a kind the window can't show, or that fails to load with no place set, is
 * the attachment with an image icon, under its name.
 */
export function AttachedImage({ image, label = t("transcript.attachment.imageLabel") }: { image: { media_type: string; data: string }; label?: string }) {
  const [state, setState] = useState<"drawing" | "drawn" | "failed">("drawing");
  const size = useMemo(() => imageSize(image.data), [image.data]);
  if (!image.media_type.toLowerCase().startsWith("image/") || (state === "failed" && !size)) return <AttachmentChip kind="image" name={label} />;
  // The header's size reaches the CSS as custom properties; the cap and the proportions are the stylesheet's.
  const place = size && ({ "--image-width": `${size.width}px`, "--image-ratio": `${size.width} / ${size.height}`, "--image-aspect": size.width / size.height } as CSSProperties);
  return (
    <li className="transcript-attachment-image">
      <span className="attachment-image" style={place} data-sized={size ? "" : undefined} data-state={state}>
        {state === "failed" ? (
          <span className="attachment-image-failed">
            <Icon icon={Image} size="icon-sm" />
            {label}
          </span>
        ) : (
          <img src={`data:${image.media_type};base64,${image.data}`} alt={label} onLoad={() => setState("drawn")} onError={() => setState("failed")} />
        )}
      </span>
    </li>
  );
}
