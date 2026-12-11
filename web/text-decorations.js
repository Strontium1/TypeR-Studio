// Script decorations are independent of emphasis, so their ranges can overlap.
window.TypeRTextDecorations = (() => {
  const formats = {
    underline: { token: "++", value: "underlineOnLeftInVertical", css: "underline", icon: "U", title: "Underline" },
    strikethrough: { token: "~~", value: "xHeightStrikethroughOn", css: "line-through", icon: "S", title: "Strikethrough" },
  };

  function spans(line, token) {
    const ranges = [];
    let open = -1;
    for (let i = line.indexOf(token); i >= 0; i = line.indexOf(token, i + token.length)) {
      let slash = i;
      while (slash && line[slash - 1] === "\\") slash--;
      if ((i - slash) % 2) continue;
      if (open < 0) open = i;
      else {
        ranges.push([open, i]);
        open = -1;
      }
    }
    return ranges;
  }

  function parse(source, emphasis) {
    const base = emphasis(source);
    if (!source || !/~~|\+\+/.test(source)) return base;
    const events = new Map();
    let offset = 0;
    for (const line of source.split("\n")) {
      for (const [field, format] of Object.entries(formats)) {
        for (const [start, end] of spans(line, format.token)) {
          events.set(offset + start, { field, opening: true });
          events.set(offset + end, { field, opening: false });
        }
      }
      offset += line.length + 1;
    }
    if (!events.size) return base;

    const overlaySegments = [];
    const runs = [];
    const active = {};
    let position = 0;
    for (const segment of base.overlaySegments) {
      let i = 0;
      while (i < segment.text.length) {
        const event = events.get(position);
        const start = i;
        if (event) {
          overlaySegments.push({ ...segment, text: segment.text.slice(i, i + 2), hidden: true, marker: event.opening ? "open" : "close" });
          if (event.opening) active[event.field] = formats[event.field].value;
          else delete active[event.field];
          i += 2;
        } else {
          do { i++; } while (i < segment.text.length && !events.has(position + i - start));
          const text = segment.text.slice(start, i);
          const style = Object.keys(active).length ? { textStyle: { ...active } } : {};
          overlaySegments.push({ ...segment, text, ...style });
          if (!segment.hidden) runs.push({ text, bold: segment.bold, italic: segment.italic, ...style });
        }
        position += i - start;
      }
    }
    return { text: runs.map(run => run.text).join(""), runs, overlaySegments, hasFormatting: true };
  }

  // Edit each selected physical line separately. Strip only this format's paired
  // delimiters, change the selected interval, then put the delimiters back.
  function toggle(source, start, end, field) {
    const { token } = formats[field];
    let offset = 0;
    const lines = source.split("\n").map(line => {
      const from = Math.max(0, start - offset);
      const to = Math.min(line.length, end - offset);
      offset += line.length + 1;
      if (from >= to) return { text: line };
      const markers = new Map(spans(line, token).flatMap(([left, right]) => [[left, true], [right, false]]));
      const chars = [], enabled = [], positions = [0];
      let on = false;
      for (let i = 0; i < line.length;) {
        if (markers.has(i)) {
          on = markers.get(i);
          i += 2;
          positions.push(chars.length, chars.length);
        } else {
          chars.push(line[i++]);
          enabled.push(on);
          positions.push(chars.length);
        }
      }
      return { text: line, chars, enabled, from: positions[from], to: positions[to] };
    });
    const enable = lines.some(line => line.enabled?.slice(line.from, line.to).includes(false));
    let selectionStart, selectionEnd, length = 0;
    for (const line of lines) {
      if (line.chars && line.from < line.to) {
        line.enabled.fill(enable, line.from, line.to);
        let result = "", on = false;
        for (let i = 0; i < line.chars.length; i++) {
          if (on !== line.enabled[i]) { result += token; on = line.enabled[i]; }
          if (i === line.from && selectionStart === undefined) selectionStart = length + result.length;
          result += line.chars[i];
          if (i + 1 === line.to) selectionEnd = length + result.length;
        }
        line.text = result + (on ? token : "");
      }
      length += line.text.length + 1;
    }
    return { text: lines.map(line => line.text).join("\n"), selectionStart: selectionStart ?? start, selectionEnd: selectionEnd ?? end };
  }

  function preview(style, run) {
    if (run.textStyle) style.textDecoration = Object.keys(formats).filter(key => run.textStyle[key]).map(key => formats[key].css).join(" ");
    return style;
  }

  function shortcut(event) {
    const key = event.key.toLowerCase();
    if (!event.shiftKey && key === "u") return "underline";
    if (event.shiftKey && key === "x") return "strikethrough";
  }

  function buttons(create, keepFocus, apply) {
    return Object.entries(formats).map(([field, format]) => create("button", {
      key: field, type: "button", title: format.title + (field === "underline" ? " (Ctrl+U)" : " (Ctrl+Shift+X)"), "aria-label": format.title,
      onMouseDown: keepFocus, onClick: () => apply(field), style: { textDecoration: format.css },
    }, format.icon));
  }
  return { parse, toggle, preview, buttons, shortcut };
})();
