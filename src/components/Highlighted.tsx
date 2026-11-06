import { Fragment } from "react";
import { MARK_CLASS, splitParts } from "../lib/highlight";

interface Props {
  text: string;
  /** Texto a marcar; vacío = se pinta tal cual. */
  query?: string;
}

/** Pinta `text` con las coincidencias de `query` envueltas en `<mark>`. */
export default function Highlighted({ text, query = "" }: Props) {
  if (!query.trim()) return <>{text}</>;
  return (
    <>
      {splitParts(text, query).map((p, i) =>
        p.hit ? (
          <mark key={i} className={MARK_CLASS}>
            {p.text}
          </mark>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
