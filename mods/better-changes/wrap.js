import { div } from "gpui-kit";
import { shared, setShared } from "herdr";

const KEY = "files-open-with.soft-wrap";
const applied = new WeakMap();

export const softWrap = () => shared(KEY) === true;

function apply(code, wrap) {
  if (applied.get(code) === wrap) return;
  code.set_soft_wrap(wrap);
  applied.set(code, wrap);
}

export function wrapButton(code, t) {
  const wrap = softWrap();
  apply(code, wrap);
  return div().id("fow-wrap").flex_none().px(8).h(24).flex().items_center().rounded(6).text_size(12)
    .text_color(wrap ? t.foreground : t.muted).cursor_pointer()
    .hover(s => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => {
      const next = !softWrap();
      apply(code, next);
      setShared(KEY, next);
      cx.notify();
    }).child(wrap ? "Wrap: On" : "Wrap: Off");
}
