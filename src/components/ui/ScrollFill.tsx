/**
 * A list that fills its card's height and scrolls inside it.
 *
 * For the panels whose content grows without bound — the stage log, the alert
 * list. Laid out in flow, their rows set the card's height, the grid stretched
 * every card in the row to match, and the page grew blank space several
 * screens tall under the shorter cards beside them. Positioned absolutely, the
 * rows cannot stretch anything: the card takes its height from its neighbours,
 * and `minHeight` keeps the list usable next to a short one.
 *
 * Use inside a `fill` CardBody of a `fill` Card.
 */

import type { HTMLAttributes, Ref } from "react";

export function ScrollFill({
  minHeight = 320,
  scrollRef,
  className = "",
  ...props
}: HTMLAttributes<HTMLDivElement> & { minHeight?: number; scrollRef?: Ref<HTMLDivElement> }) {
  return (
    <div className="relative flex-1" style={{ minHeight }}>
      <div ref={scrollRef} tabIndex={0} {...props} className={`absolute inset-0 overflow-y-auto ${className}`} />
    </div>
  );
}
