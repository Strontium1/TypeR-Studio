// Harmonize Text Sizes: the size of each text set from its bubble, and from the other bubbles of the
// page and of the chapter. Not the largest size each bubble can hold, which gives a page of
// twenty sizes: one size for a font, the largest that most of its bubbles hold with room to
// spare, and a smaller one, a step or two under, only where a bubble is too small for it. That
// is what a typesetter does by hand, measured on finished chapters: nine texts in ten at one
// size, the others a pixel or two under it, and never one over.
//
// A text fits when its lines, broken again for the size tried, stay clear of the bubble's wall
// by a share of that size, on every side: how far the nearest letter is from the wall is what
// reads as tight or airy, not how much of the bubble is filled. A text whose size doesn't change
// and that isn't tight is left exactly as it is.
//
// The first part is geometry on plain numbers, with no page and no layer in it: it also runs
// without a browser (scripts/test-harmonize.js). The second reads the page and writes the layers.

(function () {
  "use strict";

  /* ================================ the fitting ================================ */

  // The rows of a bubble a text can use, around the column of its middle: on each row, how far
  // the wall is on the nearer side. `bubble.runs` has, for each of its rows, the filled spans
  // [from, to, from, to...] in page pixels. In a bubble with several texts (its two halves, its
  // lobes), each has what is nearer to its own letters than to the others': `own` is this
  // text's box, `others` theirs.
  const apartFrom = (box, x, y) => {
    const dx = x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
    const dy = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
    return Math.sqrt(dx * dx + dy * dy);
  };
  // `lent`: how far past halfway to the others a text's part goes. Another text isn't a wall:
  // two texts may be nearer to each other than either is to the bubble's line.
  const roomAt = (bubble, cx, cy, own, others, lent) => {
    const half = new Float32Array(bubble.height);
    const shared = Boolean(own && others && others.length);
    const mine = (x, y) => {
      const d = apartFrom(own, x, y) - (lent || 0);
      for (let i = 0; i < others.length; i++) {
        if (apartFrom(others[i], x, y) < d) return false;
      }
      return true;
    };
    for (let iy = 0; iy < bubble.height; iy++) {
      const row = bubble.runs[iy];
      const y = bubble.top + iy + 0.5;
      let left = 0;
      let right = -1;
      for (let i = 0; i < row.length; i += 2) {
        if (row[i] <= cx && cx < row[i + 1]) {
          left = row[i];
          right = row[i + 1];
          break;
        }
      }
      if (shared && right > left) {
        if (!mine(cx, y)) right = left - 1;
        else {
          let x = Math.floor(cx);
          while (x - 1 >= left && mine(x - 0.5, y)) x--;
          left = Math.max(left, x);
          x = Math.ceil(cx);
          while (x + 1 <= right && mine(x + 0.5, y)) x++;
          right = Math.min(right, x);
        }
      }
      half[iy] = right > left ? Math.min(cx - left, right - cx) : -1;
    }
    return { top: bubble.top, half, cx, cy };
  };

  // The narrowest the room gets between two heights, or -1 past the bubble
  const narrowest = (room, from, to) => {
    const first = Math.floor(from - room.top);
    const last = Math.max(first, Math.ceil(to - room.top) - 1);
    if (first < 0 || last >= room.half.length) return -1;
    let least = Infinity;
    for (let i = first; i <= last; i++) {
      if (room.half[i] < least) least = room.half[i];
    }
    return least;
  };

  // A text as the fitting sees it: `words`, each { w, gap, hy } (its width, the space that
  // follows it on a line, whether ending a line there takes a hyphen), `hyphen` (a hyphen's
  // width), `lead` (from a baseline to the next), `asc` and `desc` (how far its ink goes over
  // and under a baseline). Pixels, at the size it was measured at; `k` scales it all.
  const prefixOf = (text) => {
    if (text.prefix) return text.prefix;
    const prefix = new Float64Array(text.words.length + 1);
    text.words.forEach((word, i) => { prefix[i + 1] = prefix[i] + word.w + word.gap; });
    text.prefix = prefix;
    return prefix;
  };
  const widthOf = (text, from, to) => {
    const prefix = prefixOf(text);
    const last = text.words[to - 1];
    return prefix[to] - prefix[from] - last.gap + (last.hy && to < text.words.length ? text.hyphen : 0);
  };

  // Where each of n lines is, top to bottom, the block's ink centred on the room's middle
  const bandsOf = (text, room, k, n) => {
    const height = ((n - 1) * text.lead + text.asc + text.desc) * k;
    const top = room.cy - height / 2;
    const bands = [];
    for (let i = 0; i < n; i++) bands.push([top + i * text.lead * k, top + (i * text.lead + text.asc + text.desc) * k]);
    return bands;
  };
  // The widest each line may be to stay `clear` of the wall, every way
  const capsOf = (room, bands, clear) => bands.map(([from, to]) => 2 * (narrowest(room, from - clear, to + clear) - clear));

  // Can the words go on exactly these lines, in order, none wider than its cap? Which starts a
  // line can have is followed line after line: a line may end wherever one of its possible
  // starts leaves it narrow enough.
  // Reusable buffers for goesIn (called tens of thousands of times per chapter)
  let goesReachA = new Uint8Array(64);
  let goesReachB = new Uint8Array(64);
  let goesBefore = new Int32Array(65);
  const goesIn = (text, k, caps) => {
    const words = text.words;
    const m = words.length;
    const n = caps.length;
    if (n > m) return false;
    if (m + 1 > goesReachA.length) {
      const capLen = Math.max(m + 1, goesReachA.length * 2);
      goesReachA = new Uint8Array(capLen);
      goesReachB = new Uint8Array(capLen);
      goesBefore = new Int32Array(capLen + 1);
    }
    const prefix = prefixOf(text);
    let reach = goesReachA;
    let next = goesReachB;
    reach.fill(0, 0, m + 1);
    reach[0] = 1;
    const before = goesBefore;
    for (let line = 0; line < n; line++) {
      const cap = caps[line] / k;
      if (!(cap > 0)) return false;
      next.fill(0, 0, m + 1);
      // How many possible starts there are before each word
      before[0] = 0;
      for (let i = 0; i <= m; i++) before[i + 1] = before[i] + reach[i];
      let start = 0;
      let any = false;
      const lastEnd = m - (n - 1 - line);
      for (let end = line + 1; end <= lastEnd; end++) {
        const word = words[end - 1];
        const extra = word.hy && end < m ? text.hyphen : 0;
        // The earliest start that keeps the line within its cap
        while (start < end && prefix[end] - prefix[start] - word.gap > cap) start++;
        let from = start;
        while (extra && from < end && prefix[end] - prefix[from] - word.gap + extra > cap) from++;
        if (from < end && before[end] - before[from] > 0) {
          next[end] = 1;
          any = true;
        }
      }
      if (!any) return false;
      const tmp = reach;
      reach = next;
      next = tmp;
    }
    return reach[m] === 1;
  };

  // The most room a text can have around it on n lines at this scale: how far its ink stays
  // from the wall, every way, with the best breaks. -1 when it doesn't go in at all.
  const clearOn = (text, room, k, n) => {
    const bands = bandsOf(text, room, k, n);
    if (!goesIn(text, k, capsOf(room, bands, 0))) return -1;
    let low = 0;
    let high = narrowest(room, bands[0][0], bands[n - 1][1]);
    for (let turn = 0; turn < 12 && high - low > 0.25; turn++) {
      const middle = (low + high) / 2;
      if (goesIn(text, k, capsOf(room, bands, middle))) low = middle;
      else high = middle;
    }
    return low;
  };

  // The lines that read best on n lines, all `clear` of the wall: each as full of its own row
  // as the others, so that the text takes the shape of its bubble. One line much shorter than
  // its row beside full ones is what looks wrong; a cut word costs as much as that.
  const HYPHEN_COST = 6;
  const breaksFor = (text, room, k, n, clear) => {
    const m = text.words.length;
    const bands = bandsOf(text, room, k, n);
    const caps = capsOf(room, bands, clear);
    const wide = capsOf(room, bands, 0).map((cap) => Math.max(1, cap));
    const total = widthOf(text, 0, m) * k;
    const sum = wide.reduce((a, b) => a + b, 0);
    const size = (text.asc + text.desc) * k || 1;
    const targets = wide.map((cap) => (total * cap) / sum);
    const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
    const back = Array.from({ length: n + 1 }, () => new Int32Array(m + 1).fill(-1));
    cost[0][0] = 0;
    for (let line = 0; line < n; line++) {
      for (let from = line; from < m; from++) {
        if (cost[line][from] === Infinity) continue;
        const lastEnd = m - (n - 1 - line);
        for (let end = from + 1; end <= lastEnd; end++) {
          const width = widthOf(text, from, end) * k;
          if (width > caps[line]) {
            if (!(text.words[end - 1].hy && end < m)) break;
            continue;
          }
          const miss = (width - targets[line]) / size;
          const price = cost[line][from] + miss * miss + (text.words[end - 1].hy && end < m ? HYPHEN_COST : 0);
          if (price < cost[line + 1][end]) {
            cost[line + 1][end] = price;
            back[line + 1][end] = from;
          }
        }
      }
    }
    if (cost[n][m] === Infinity) return null;
    const ends = [];
    for (let line = n, end = m; line > 0; line--) {
      ends.unshift(end);
      end = back[line][end];
    }
    return { ends, cost: cost[n][m], widths: ends.map((end, i) => widthOf(text, i ? ends[i - 1] : 0, end) * k), bands };
  };

  // The best a text can do at this scale, whatever its number of lines: { clear, n }, clear in
  // pixels (-1: it doesn't go in). Among the numbers of lines that leave about as much room,
  // the fewest: a column of single words is clear of the wall, and reads badly.
  const SAME_ROOM = 0.9;
  const bestAt = (text, room, k) => {
    const most = Math.min(text.words.length, 14);
    const found = [];
    let best = -1;
    for (let n = 1; n <= most; n++) {
      const height = ((n - 1) * text.lead + text.asc + text.desc) * k;
      if (narrowest(room, room.cy - height / 2, room.cy + height / 2) <= 0) break;
      const clear = clearOn(text, room, k, n);
      found.push({ n, clear });
      if (clear > best) best = clear;
    }
    if (best < 0) return { clear: -1, n: 0 };
    return found.find((entry) => entry.clear >= best * SAME_ROOM);
  };

  // How clear of the wall a rectangle of the page is, every way: 0 when it touches, -1 across it
  const clearOfRect = (bubble, rect, own, others, lent, knownRoom) => {
    const cx = (rect.left + rect.right) / 2;
    const room = knownRoom && Math.abs(knownRoom.cx - cx) < 0.5 ? knownRoom : roomAt(bubble, cx, (rect.top + rect.bottom) / 2, own, others, lent);
    const halfWidth = (rect.right - rect.left) / 2;
    const fits = (clear) => narrowest(room, rect.top - clear, rect.bottom + clear) - clear >= halfWidth;
    if (!fits(0)) return -1;
    let low = 0;
    let high = narrowest(room, rect.top, rect.bottom);
    for (let turn = 0; turn < 12 && high - low > 0.25; turn++) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    return low;
  };

  // How clear of the wall a text stays with the lines it has, at this scale: `ends` says where
  // each line ends, in words
  const clearWith = (text, room, k, ends) => {
    const bands = bandsOf(text, room, k, ends.length);
    const widths = ends.map((end, i) => widthOf(text, i ? ends[i - 1] : 0, end) * k);
    const fits = (clear) => capsOf(room, bands, clear).every((cap, i) => widths[i] <= cap);
    if (!fits(0)) return -1;
    let low = 0;
    let high = narrowest(room, bands[0][0], bands[bands.length - 1][1]);
    for (let turn = 0; turn < 12 && high - low > 0.25; turn++) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    return low;
  };

  /* ================================ the sizes ================================ */

  // What Harmonize Text Sizes goes by, measured on chapters set by hand (three series, 600 texts): at the
  // size a typesetter gives a font, nine texts in ten stay 0.6 of that size clear of their
  // bubble's wall, and a text is only set smaller when it would come within 0.3 of it.
  //   tight   closer to the wall than this share of its size, a text doesn't fit
  //   airy    this clear of the wall, a text has all the room it needs
  //   roomy   the share of a font's texts that are airy at the size its bubbles call for
  //   near    a size down to this share of the one the bubbles call for is kept: it was chosen
  //           (by hand it is never under 0.81 of it, on a page or on a chapter)
  //   page    on one page, the share of fitting texts under which the whole page goes down a step
  //   floor   how small a text may get in a small bubble, as a share of the font's size
  //   few     with fewer texts than this, a font's bubbles don't tell what size they call for
  //   stride  from a size to the next one down, as a share of the size
  //   spread  a font's size is never under this share of the one half of its bubbles call for
  //           (by hand, nine bubbles in ten hold 0.76 to 0.87 of what half of them hold: under 0.7, the
  //           small ones are too many to set the size of the others)
  //   air     how much room is asked, 1 being what was measured: under it the bubbles are fuller
  //           (tight and airy are that share of themselves), over it the texts have more air
  //   room    the same, asked as sizes: so many steps under what the bubbles call for (airier),
  //           or over it when under zero (fuller). The share it comes to is found (see airFor).
  //   refit   the sizes the texts have are not kept for being near what the bubbles call for:
  //           each font goes to that size (the room asked for has just been chosen)
  //   fitted  the sizes found that way for these pages' fonts ({ group: size }): the other
  //           pages of the chapter take them too, where they suit
  const RULES = { tight: 0.3, airy: 0.6, roomy: 0.9, near: 0.78, page: 0.6, floor: 0.7, few: 9, stride: 0.055, spread: 0.7, air: 1, refit: false };
  // The rules a run goes by: the usual ones, these over them, and the room asked for counted in
  const rulesOf = (rules) => {
    const r = Object.assign({}, RULES, rules);
    if (r.air > 0 && r.air !== 1) {
      r.tight *= r.air;
      r.airy *= r.air;
    }
    r.air = 1;
    return r;
  };
  // The share of a font's texts its size must fit, the others being the small bubbles. One
  // page tells less than a chapter: a page of hand-set texts has up to two in ten that don't
  // fit at the size of the others, a chapter one in ten.
  const mostOf = (count) => 0.9 - 0.45 / Math.sqrt(count);
  // The same of the share that must be airy: a few pages with one panel of small bubbles
  // would bring the size of a whole chapter down
  const roomyOf = (count, rules) => rules.roomy - (count < 60 ? ((0.3 / Math.sqrt(count)) * (60 - count)) / 60 : 0);

  const share = (list, size, clear) => (list.length ? list.filter((item) => item.fit(size) >= clear).length / list.length : 1);
  // A font's texts, before a size is found for them: the size most of them have, the step from
  // a size to the next, and its ordinary texts (`body`). Null for a font set by eye.
  const prepare = (list, group, r) => {
    // The size most of them have: the font's own, as its style set it
    const counts = new Map();
    list.forEach((item) => counts.set(item.size, (counts.get(item.size) || 0) + 1));
    let usual = list[0].size;
    counts.forEach((count, size) => {
      if (count > counts.get(usual) || (count === counts.get(usual) && size > usual)) usual = size;
    });
    // From a size to the next one down: about a twentieth of the size, in whole steps of
    // what is typed. 16, 15, 14 px; 40, 38, 36 px; 7.5, 7, 6.5 pt on a 168 ppi page.
    const grain = list[0].step || 1;
    const asked = r.base && r.base[group] > 0 ? r.base[group] : 0;
    let steady = list.length >= 3 && counts.get(usual) >= list.length * 0.4;
    // Sizes in disorder around one size (15, 16, 17 for a font that should have had one, on a
    // page lettered by several hands, or a size at a time): one font's ordinary text all the
    // same, around the size in their middle. Three in four within a sixth of it, or they are
    // not in disorder: they were set one by one. And six texts at least: three shouts of
    // three sizes were each given theirs.
    let over = 1.1;
    if (!steady && list.length >= 6) {
      const sorted = list.map((item) => item.size).sort((a, b) => a - b);
      const middle = sorted[Math.floor(sorted.length / 2)];
      if (sorted.filter((size) => size >= middle * 0.85 && size <= middle * 1.18).length >= sorted.length * 0.75) {
        usual = Math.round(middle / grain) * grain;
        steady = true;
        over = 1.18;
      }
    }
    const step = Math.max(grain, Math.round((usual * r.stride) / grain) * grain);
    // A font set at every size (shouts, thoughts, titles), or two texts: set by eye, and left so
    if (!steady && !asked) return null;
    // What was set larger on purpose, or much smaller in a bubble with room to spare (a
    // whisper), isn't the font's ordinary text: left as it is too
    const apart = (item) => item.size > usual * over || (item.size <= usual * 0.8 && item.fit(item.size) >= r.airy * 2);
    return { group, usual, grain, asked, step, body: asked ? list : list.filter((item) => !apart(item)) };
  };
  // The size a font's bubbles call for: the largest that leaves most of them airy.
  // What goes in its bubble at no size isn't in a bubble: it says nothing of them (`placed`:
  // the others). And a font whose bubbles are of every size (thoughts, asides) isn't brought
  // down to its smallest ones: not under `spread` of what half of them call for.
  const calledFor = (font, r) => {
    const { usual, grain } = font;
    const least = Math.max(grain, Math.round((usual * 0.4) / grain) * grain);
    const placed = font.body.filter((item) => item.fit(least) >= r.tight);
    const nMax = Math.floor((usual * 3) / grain);
    if (!placed.length || nMax < 1) return { placed, called: 0 };
    const roomy = roomyOf(placed.length, r);
    const cache = new Map();
    const airyAt = (idx) => {
      let value = cache.get(idx);
      if (value === undefined) {
        value = share(placed, idx * grain, r.airy);
        cache.set(idx, value);
      }
      return value;
    };
    // Binary search for the largest step meeting a threshold (airyAt is monotone non-increasing,
    // except for a possible single-step bump at `usual` where real measured clearance applies)
    const largestAt = (lo, hi, target) => {
      if (lo > hi || airyAt(lo) < target) return 0;
      let low = lo;
      let high = hi;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (airyAt(mid) >= target) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    const usualIdx = Math.round(usual / grain);
    const bump = (idx, hi, target) => (usualIdx > idx && usualIdx <= hi && airyAt(usualIdx) >= target ? usualIdx : idx);
    let halfIdx = bump(largestAt(1, nMax, 0.5), nMax, 0.5);
    let calledIdx;
    if (roomy <= 0.5) {
      calledIdx = bump(largestAt(1, nMax, roomy), nMax, roomy);
    } else if (!halfIdx) {
      calledIdx = 0;
    } else {
      const floorIdx = Math.max(1, Math.floor((halfIdx * grain * r.spread) / grain));
      const direct = bump(largestAt(floorIdx, halfIdx, roomy), halfIdx, roomy);
      calledIdx = Math.max(direct, floorIdx);
    }
    return { placed, called: calledIdx * grain };
  };
  // The room asked for as sizes (`rules.room`): that many steps under what the bubbles call
  // for (airier), or over it (fuller, under zero). What share of the usual room makes the
  // bubbles of the font with the most texts call for that size is what the rules then go by,
  // for every font: a text is tight, or airy, by that share of what it usually takes.
  // Without a font with texts enough to tell, about a quarter more or less of it a step.
  const ROOMS = { "-2": 0.58, "-1": 0.76, 1: 1.3, 2: 1.7 };
  const airFor = (groups, rules, room) => {
    const r = rulesOf(Object.assign({}, rules, { air: 1 }));
    let main = null;
    groups.forEach((list, group) => {
      const font = prepare(list, group, r);
      if (font && !font.asked && font.body.length >= r.few && (!main || font.body.length > main.body.length)) main = font;
    });
    const roughly = ROOMS[room] || 1;
    if (!main) return roughly;
    const { placed, called } = calledFor(main, r);
    const target = called - room * main.step;
    if (!called || !placed.length || target < main.grain) return roughly;
    // How clear of the wall the texts must be asked to be for a size to be the one called for:
    // as much as the least airy of the share of them that must be airy is, at that size
    const need = Math.max(1, Math.ceil(roomyOf(placed.length, r) * placed.length - 1e-9));
    const least = (size) => placed.map((item) => item.fit(size)).sort((a, b) => b - a)[need - 1];
    const here = least(target);
    const above = least(target + main.grain);
    if (!(here > 0)) return roughly;
    // Between what would call for the size above and what this one bears
    const airy = above > 0 && above < here ? Math.sqrt(above * here) : here * 0.97;
    return Math.max(0.3, Math.min(3, airy / r.airy));
  };

  // The sizes of a set of texts. Each item: { id, page, group, bubble, size, step, fit(size) }
  //   size   the size it has, in the unit sizes are typed in; step, that unit's step
  //   fit    how clear of the wall it can be at a size, as a share of that size (-1: it doesn't go in)
  //   bubble what tells its bubble from the others, or null
  // `rules.base`: a size per group ({ group: size }) rather than the one found; `rules.prior`:
  // the sizes found before, for the same fonts on other pages.
  // Answers { sizes: Map id -> { size, tight }, bases: Map group -> { size, usual, count } },
  // and `air`, the share of the usual room it went by.
  // A text with no entry keeps its size: a font set at every size, a text made larger or much
  // smaller on purpose, one that goes in its bubble at no size.
  const sizesFor = (items, rules) => {
    const sizes = new Map();
    // The ordinary texts of a font that go in their bubble at no size it could give them
    const misfits = new Set();
    const bases = new Map();
    const groups = new Map();
    items.forEach((item) => {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group).push(item);
    });
    const given = rules && rules.air > 0 ? rules.air : 0;
    const air = given || (rules && rules.room ? airFor(groups, rules, rules.room) : 1);
    const r = rulesOf(Object.assign({}, rules, { air }));
    // The largest size from `from` down that fits. Each step down costs some of the text's
    // reading: the smaller it gets, the closer to the wall it is let to be, down to half of
    // what is asked at the font's size. Null when it goes in its bubble at none of them:
    // what was found around it isn't a bubble that holds it, and it is left as it is.
    const down = (item, from, step) => {
      const steps = Math.max(1, Math.floor((from * (1 - r.floor)) / step + 1e-6));
      let last = null;
      for (let i = 0; i <= steps; i++) {
        const size = from - i * step;
        if (size < step) break;
        const clear = item.fit(size);
        if (clear >= r.tight * Math.max(0.5, 1 - 0.17 * i)) return { size, tight: clear < r.tight };
        if (clear >= 0) last = size;
      }
      return last ? { size: last, tight: true } : null;
    };
    // The fonts with many texts first: the few texts of another font follow what they found
    let followed = 1;
    let followedCount = 0;
    const ordered = Array.from(groups.entries()).sort((a, b) => b[1].length - a[1].length);
    ordered.forEach(([group, list]) => {
      const font = prepare(list, group, r);
      if (!font) return;
      const { usual, grain, asked, step, body } = font;
      let base = asked || usual;
      if (!asked && body.length >= r.few) {
        // The size the texts have is kept when it is near the one their bubbles call for, or
        // over it and still fitting most of them: it was chosen. One far from it was not
        // chosen for these pages.
        const { placed, called } = calledFor(font, r);
        const chosen = (size) => (!called || size >= called * r.near) && share(placed, size, r.tight) >= mostOf(placed.length);
        // Far from it: the size found for this font on the pages done before, when it suits
        // these too (a chapter done a page at a time comes out at one size), or the one called for
        const before = r.prior && r.prior[group];
        const fitted = r.fitted && r.fitted[group];
        if (placed.length && r.refit) base = called || usual;
        else if (placed.length && fitted && chosen(fitted)) base = fitted;
        else if (placed.length && !chosen(usual)) base = before && chosen(before) ? before : called || usual;
        if (body.length > followedCount) {
          followedCount = body.length;
          followed = base / usual;
        }
      } else if (!asked) {
        // Too few texts to tell what their bubbles call for: the size they have, moved as the
        // font with the most texts was, and down while half of them don't fit
        const before = !r.refit && ((r.fitted && r.fitted[group]) || (r.prior && r.prior[group]));
        if (followed !== 1) base = before || Math.max(grain, Math.round((usual * followed) / grain) * grain);
        let lower = base;
        while (lower - step >= base * r.floor && share(body, lower, r.tight) < 0.5) lower -= step;
        if (share(body, lower, r.tight) >= 0.5) base = lower;
      }
      bases.set(group, { size: base, usual, count: body.length });
      const pages = new Map();
      body.forEach((item) => {
        if (!pages.has(item.page)) pages.set(item.page, []);
        pages.get(item.page).push(item);
      });
      pages.forEach((texts) => {
        // A page of small bubbles: all of it a step down, rather than half of it, when a step
        // or two is all it takes for most of them to fit
        let own = base;
        if (texts.length >= 3 && share(texts, base, r.tight) < r.page) {
          const lower = [base - step, base - 2 * step].find((size) => size >= step && share(texts, size, r.tight) >= r.page);
          if (lower) own = lower;
        }
        texts.forEach((item) => {
          const found = down(item, own, step);
          if (found) sizes.set(item.id, found);
          else misfits.add(item.id);
        });
        // The texts of the page that don't fit at its size share one smaller size, rather than
        // each its own: the one that suits the most of them. A size suits a text that fits at
        // it, or nearly; one under what the text could have suits it less, step after step. A
        // bubble far smaller than the others keeps its own size.
        const small = texts.filter((item) => sizes.has(item.id) && sizes.get(item.id).size < own);
        if (small.length < 2) return;
        const need = new Map(small.map((item) => [item.id, sizes.get(item.id).size]));
        const nearly = new Map(small.map((item) => {
          let size = need.get(item.id);
          while (size + step < own && item.fit(size + step) >= r.tight / 2) size += step;
          return [item.id, size];
        }));
        let shared = 0;
        let suited = 0;
        for (let size = own - step; size >= Math.min(...need.values()); size -= step) {
          let score = 0;
          small.forEach((item) => {
            const wanted = need.get(item.id);
            if (wanted <= size && size <= nearly.get(item.id)) score += 1;
            else if (wanted > size) score += Math.max(0, 1 - (0.34 * (wanted - size)) / step);
          });
          if (score > suited + 1e-9) {
            suited = score;
            shared = size;
          }
        }
        small.forEach((item) => {
          const wanted = need.get(item.id);
          if (wanted === shared || nearly.get(item.id) < shared || wanted - shared > 2 * step) return;
          sizes.set(item.id, { size: shared, tight: sizes.get(item.id).tight || shared > wanted });
        });
      });
    });
    // The texts of one bubble (its two halves, its lobes) speak with one voice
    const together = new Map();
    items.forEach((item) => {
      if (item.bubble === null || item.bubble === undefined || !sizes.has(item.id)) return;
      const key = item.group + "|" + item.bubble;
      if (!together.has(key)) together.set(key, []);
      together.get(key).push(item);
    });
    together.forEach((list) => {
      if (list.length < 2) return;
      const least = Math.min(...list.map((item) => sizes.get(item.id).size));
      list.forEach((item) => { sizes.get(item.id).size = least; });
    });
    return { sizes, bases, air, misfits };
  };

  const Core = { roomAt, narrowest, widthOf, bandsOf, capsOf, goesIn, clearOn, clearWith, breaksFor, bestAt, clearOfRect, sizesFor, rulesOf, RULES };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = Core;
    return;
  }
  /* ================================= the pages ================================= */

  const PS = window.TypeRPhotoshop;

  // Only marks: "!!!", "...", "?!". They are set by eye, often much larger than the rest
  const MARKS = /^[\s!?.,;:…~\-—–·•*♪♫♥♡★☆‼⁉]+$/u;
  // What never starts a line, whatever space is before it ("Quoi !", "Vraiment ?" as French
  // writes them), and what never ends one
  const CLOSING = /^[!?:;»”’)\]…%.,‼⁉]/u;
  const OPENING = /(?:[«“‘(\[¿¡]|^[—–-]+)$/u;
  const LETTER = /[\p{L}\p{N}]/u;
  // A text closer than this to its bubble's wall, as a share of its size, has its lines set
  // again even when its size doesn't change: it touches, or nearly
  const TOUCHING = 0.12;

  // A bubble's mask as the spans of each of its rows
  const runsOf = (bubble, mask) => {
    const rows = [];
    for (let y = 0; y < bubble.height; y++) {
      const row = [];
      for (let x = 0, i = y * bubble.width; x < bubble.width; x++, i++) {
        if (!mask[i]) continue;
        const from = x;
        while (x + 1 < bubble.width && mask[i + 1]) {
          x++;
          i++;
        }
        row.push(bubble.left + from, bubble.left + x + 1);
      }
      rows.push(row);
    }
    return rows;
  };
  const inRuns = (rows, top, x, y) => {
    const row = rows[Math.floor(y) - top];
    if (!row) return false;
    for (let i = 0; i < row.length; i += 2) {
      if (row[i] <= x && x < row[i + 1]) return true;
    }
    return false;
  };

  // What keeps a text out of it: its letters go where they are put (an SFX, a text on a
  // surface or along a shape), it is turned, written downwards, cut between two pages, or locked
  const leftAlone = (layer, byId) => {
    const lt = layer.params && layer.params.layerText;
    if (!lt || !String(lt.textKey || "").trim()) return "empty";
    if (layer.sfx || (layer.group && byId.get(layer.group) && byId.get(layer.group).sfx)) return "sfx";
    if (layer.rotated || layer.warp || layer.mesh || layer.outline || PS.envelopeOn(layer)) return "shaped";
    if (lt.textShape && lt.textShape[0] && lt.textShape[0].orientation === "vertical") return "vertical";
    if (layer.across) return "across";
    for (let item = layer; item; item = item.group ? byId.get(item.group) : null) {
      if (item.locked || PS.lockOf(item, "position")) return "locked";
    }
    return "";
  };

  const keptBubbles = new WeakMap();
  const seen = new WeakMap();
  // The texts of a page as the fitting sees them, each with the room its bubble leaves it.
  // `texts`: the layers looked at (every shown text otherwise).
  const read = (doc, texts) => {
    const byId = new Map(doc.state.layers.map((layer) => [layer.id, layer]));
    const shown = (layer) => {
      for (let item = layer; item; item = item.group ? byId.get(item.group) : null) {
        if (item.visible === false) return false;
      }
      return true;
    };
    const unit = PS.typeUnitOf(doc);
    // A bubble is found from the colour under a text's middle, and comes out a little
    // different from another pixel of it: once found, it stays the same for every text and
    // every time, as long as the page's pixels are the same
    const page = PS.pagePixels(doc);
    if (!keptBubbles.has(page)) keptBubbles.set(page, []);
    const bubbles = keptBubbles.get(page);
    // How clear of the wall a text was seen to be once set at a size, with its best lines:
    // what is known of that size for it, whatever its measures say, while the page is the same
    if (!seen.has(page)) seen.set(page, new Map());
    const seenHere = seen.get(page);
    // The bubble around a text: the one that holds its middle. Looked for from its middle,
    // then from just around it when its middle falls on what is left of a letter of the page.
    const bubbleOf = (ink, size) => {
      const xMid = (ink.left + ink.right) / 2;
      const yMid = (ink.top + ink.bottom) / 2;
      const known = bubbles.findIndex((bubble) => inRuns(bubble.filled, bubble.top, xMid, yMid));
      if (known >= 0) return known;
      const margin = Math.max(4, Math.round(size * 0.6));
      const points = [[xMid, yMid], [xMid, ink.top - margin], [xMid, ink.bottom + margin], [ink.left - margin, yMid], [ink.right + margin, yMid]];
      for (let i = 0; i < points.length; i++) {
        const [x, y] = points[i];
        if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) continue;
        const body = PS.bubbleBodyAt(doc, x, y);
        if (!body) continue;
        const filled = runsOf(body, body.filled);
        if (!inRuns(filled, body.top, xMid, yMid)) continue;
        let area = 0;
        filled.forEach((row) => {
          for (let k = 0; k < row.length; k += 2) area += row[k + 1] - row[k];
        });
        // The stroke of a letter, a speck of the drawing: not what holds this text
        if (area < (ink.right - ink.left) * (ink.bottom - ink.top) * 0.5) continue;
        const runs = runsOf(body, body.body);
        const core = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
        runs.forEach((row, iy) => {
          if (!row.length) return;
          core.top = Math.min(core.top, body.top + iy);
          core.bottom = Math.max(core.bottom, body.top + iy + 1);
          core.left = Math.min(core.left, row[0]);
          core.right = Math.max(core.right, row[row.length - 1]);
        });
        if (!(core.right > core.left)) continue;
        bubbles.push({ left: body.left, top: body.top, width: body.width, height: body.height, runs, filled, body: core, area });
        return bubbles.length - 1;
      }
      return -1;
    };
    const items = [];
    // The texts it can't read, which nobody would expect it to leave out: Photoshop's pixels
    // with lines that can't be told, a box that cuts a word
    const unread = [];
    (texts || doc.state.layers.filter((layer) => layer.kind === "text" && shown(layer))).forEach((layer) => {
      if (leftAlone(layer, byId)) return;
      const lt = layer.params.layerText;
      const base = lt.textStyleRange[0].textStyle;
      const pixels = ((base.impliedFontSize || base.size) * doc.resolution) / 72;
      // A text opened from a PSD still shows Photoshop's pixels, and its lines are Photoshop's:
      // where they aren't the lines TypeR would set, those are the ones read
      const theirs = layer.raster ? PS.photoshopLines(layer, doc) : null;
      const own = PS.layoutLayer(layer, doc);
      const layout = theirs && theirs.layout ? { lines: theirs.layout.lines.map((line) => Object.assign({}, line, { x: line.x + own.anchor[0], baseline: line.baseline + own.anchor[1] })) } : own;
      const lines = layout.lines.filter((line) => line.runs.length && line.m.inkRight > line.m.inkLeft).map((line) => ({ left: line.x + line.m.inkLeft, right: line.x + line.m.inkRight, top: line.baseline - line.m.ascent, bottom: line.baseline + line.m.descent }));
      if (!lines.length || !(pixels > 0)) return;
      // Photoshop's pixels, and lines that can't be read from them: when TypeR's own lines
      // don't cover what is shown, what the text looks like isn't known, and it is left alone
      if (layer.raster && !theirs) {
        const seen = PS.boxOf(layer, doc);
        const off = Math.max(Math.abs(seen.width - (own.box.right - own.box.left)), Math.abs(seen.height - (own.box.bottom - own.box.top)));
        if (own.overflow || off > Math.max(4, pixels * 0.6)) {
          unread.push(layer.id);
          return;
        }
      }
      // A box narrower than one of its words cuts that word wherever it ends: lines nobody
      // chose, which don't say where the text may break
      const frame = lt.textShape && lt.textShape[0] && lt.textShape[0].textType === "box" ? lt.textShape[0].box : null;
      if (frame && String(lt.textKey).split(/\s+/).some((word) => word && PS.lineWidth(Array.from(word).map((ch) => ({ ch, style: base })), doc) > frame.width + 1)) {
        unread.push(layer.id);
        return;
      }
      const ink = { left: Math.min(...lines.map((line) => line.left)), right: Math.max(...lines.map((line) => line.right)), top: lines[0].top, bottom: lines[lines.length - 1].bottom };
      let asc = 0;
      let desc = 0;
      let lead = pixels * 1.2;
      layout.lines.forEach((line, index) => {
        asc = Math.max(asc, line.m.ascent);
        desc = Math.max(desc, line.m.descent);
        if (index > 0) lead = line.lead;
      });
      // Its words: where a line may end. At a space, after a hyphen, and where a word is cut
      // now (someone chose to cut it there): never anywhere else.
      const model = theirs && theirs.lines ? PS.lineModel(layer, doc, theirs.lines) : PS.lineModel(layer, doc);
      const chars = model.chars;
      if (!chars.length) return;
      const cuts = new Set(model.breaks);
      const wordAt = (index, step) => {
        let word = "";
        for (let at = index; at >= 0 && at < chars.length && chars[at].ch !== " "; at += step) word = step < 0 ? chars[at].ch + word : word + chars[at].ch;
        return word;
      };
      const stops = [];
      for (let i = 1; i < chars.length; i++) {
        const previous = chars[i - 1].ch;
        if (chars[i].ch === " ") continue;
        if (previous === " ") {
          if (cuts.has(i) || (!CLOSING.test(wordAt(i, 1)) && !OPENING.test(wordAt(i - 2, -1)))) stops.push(i);
        } else if (previous === "-" || cuts.has(i)) {
          // Inside a word, only between two of its letters: a line that ends within "..." is
          // a text too wide for its box, not a place someone chose
          if (LETTER.test(chars[i].ch) && (previous === "-" ? i > 1 && LETTER.test(chars[i - 2].ch) : LETTER.test(previous))) stops.push(i);
        }
      }
      stops.push(chars.length);
      const spaceStyle = (chars.find((item) => item.ch === " ") || chars[0]).style;
      const space = PS.lineWidth([{ ch: " ", style: spaceStyle }], doc);
      const words = [];
      const ends = [];
      let from = 0;
      stops.forEach((to) => {
        let end = to;
        while (end > from && chars[end - 1].ch === " ") end--;
        const previous = chars[to - 1].ch;
        words.push({ w: PS.lineWidth(chars.slice(from, end), doc), gap: end < to ? space : 0, hy: to < chars.length && previous !== " " && previous !== "-" });
        if (cuts.has(to) || to === chars.length) ends.push(words.length);
        from = to;
      });
      const marks = MARKS.test(lt.textKey);
      const bubble = marks ? -1 : bubbleOf(ink, pixels);
      items.push({
        doc, layer, id: layer.id, marks, bubble, ink, lines, pixels, stops, ends,
        seen: seenHere,
        seenAt: (size) => `${layer.id}|${size}|${chars.map((item) => item.ch).join("")}`,
        // A text in a box breaks where the box makes it: its lines are said when it changes,
        // so that they stay the ones that were measured
        pinned: lt.textShape && lt.textShape[0] && lt.textShape[0].textType === "box" ? model.breaks.slice() : null,
        text: { words, hyphen: PS.lineWidth([{ ch: "-", style: chars[0].style }], doc), lead, asc, desc },
        // The size as it is typed, to the hundredth; and as it is kept, which a new size is a share of
        size: Math.round((pixels / unit.pixels) * 100) / 100,
        exact: pixels / unit.pixels,
        // What a size is typed to: a pixel, or the part of a point that is about a pixel
        step: unit.pixels >= 3.5 ? 0.25 : unit.pixels >= 1.5 ? 0.5 : 1,
        unit,
        group: [base.fontPostScriptName, base.syntheticBold ? "b" : "", base.syntheticItalic ? "i" : ""].join("|"),
        font: base.fontPostScriptName,
      });
    });
    // The room each has: in a bubble with several texts, what is nearer to its own letters
    items.forEach((item) => {
      if (item.bubble < 0) return;
      const bubble = bubbles[item.bubble];
      const a = item.ink;
      const others = items.filter((other) => other !== item && other.bubble === item.bubble);
      const theirs = others.map((other) => other.ink);
      // Where it is, and the middle of its bubble when it has it to itself (where Align puts it)
      const lent = item.pixels * RULES.tight;
      item.rooms = [roomAt(bubble, (a.left + a.right) / 2, (a.top + a.bottom) / 2, a, theirs, lent)];
      if (!others.length) item.rooms.push(roomAt(bubble, (bubble.body.left + bubble.body.right) / 2, (bubble.body.top + bubble.body.bottom) / 2));
      item.real = Math.min(...item.lines.map((line) => clearOfRect(bubble, line, a, theirs, lent, item.rooms[0]))) / item.pixels;
      item.fit = fitOf(item.text, item.rooms, item.size, item.pixels, item.real);
    });
    return { doc, items, bubbles, unread };
  };
  // How clear of the wall a text can be at a size, as a share of that size. It holds the text's
  // measures and its room, and nothing of its page: it outlives a page read and let go.
  const fitOf = (text, rooms, from, pixels, real) => {
    const kept = new Map();
    return (size) => {
      if (!kept.has(size)) {
        const k = size / from;
        const clear = Math.max(...rooms.map((room) => bestAt(text, room, k).clear)) / (pixels * k);
        // At the size it has, a text is at least as clear of the wall as it is seen to be:
        // its own letters say more than their measures
        kept.set(size, size === from ? Math.max(clear, real) : clear);
      }
      return kept.get(size);
    };
  };

  // A font still loading is measured as another one: the fonts of these pages, once they are there
  const fontsOf = (docs) => {
    const names = [];
    docs.forEach((doc) => doc.state.layers.forEach((layer) => {
      if (layer.kind === "text" && layer.params && layer.params.layerText) layer.params.layerText.textStyleRange.forEach((range) => names.push(range.textStyle.fontPostScriptName));
    }));
    const Fonts = window.TypeRFonts;
    if (names.every((name) => !name || (Fonts.get(name) && Fonts.get(name).ready) || Fonts.isMissing(name))) return null;
    return Promise.race([Fonts.ready(names), new Promise((resolve) => setTimeout(resolve, 6000))]);
  };

  // What a page says of the sizes its bubbles call for, without the page: its texts in a
  // bubble, each with its size and the room it has. For the pages of a chapter that no tab
  // shows: read once (a page read without a tab, see ops.readDetached), and let go.
  const digest = async (doc) => {
    const waiting = fontsOf([doc]);
    if (waiting) await waiting;
    const page = read(doc);
    const items = page.items.filter((item) => item.bubble >= 0).map((item) => ({ id: item.id, group: item.group, font: item.font, bubble: item.bubble, size: item.size, step: item.step, unit: item.unit, real: item.real, fit: item.fit }));
    return { resolution: doc.resolution, width: doc.width, items, unread: page.unread.length };
  };

  // What Harmonize Text Sizes would do. `docs`: the pages read, which say what size the chapter's bubbles
  // call for; `options.pages`: the ones it may change (all of them otherwise); `options.only`:
  // the only texts it may change, { doc, ids }; `options.context`: what the chapter's pages
  // that no tab shows say (see digest). Answers the changes, page by page, each a layer ready
  // to take the place of the one it has the id of, and what to tell about it.
  const plan = (docs, options) => {
    const o = options || {};
    const pages = docs.map((doc) => read(doc));
    const all = [];
    pages.forEach((page, index) => page.items.forEach((item) => {
      if (item.bubble < 0) return;
      all.push(Object.assign(item, { key: index + ":" + item.id, page: index, bubbleKey: index + ":" + item.bubble }));
    }));
    // The pages no tab shows say what size the bubbles call for, and are not changed
    (o.context || []).forEach((page, index) => page.items.forEach((item) => {
      all.push(Object.assign({}, item, { key: `c${index}:${item.id}`, page: pages.length + index, bubbleKey: `c${index}:${item.bubble}`, context: index, doc: null }));
    }));
    // `options.set`: the texts this run has just set. Their lines are the best there are, so
    // how clear of the wall they are seen to be is all the room they have at that size: what
    // their measures promised and their letters don't keep sends them a step down.
    // That is kept (see `seen`): the next run doesn't take the measures' word for it again.
    const set = o.set || new Set();
    all.forEach((item) => {
      if (set.has(item.key)) item.seen.set(item.seenAt(item.size), item.real);
    });
    const fitting = (item) => (item.context !== undefined ? item.fit : (size) => {
      const known = item.seen.get(item.seenAt(size));
      if (known === undefined) return item.fit(size);
      return size === item.size ? Math.max(known, item.real) : known;
    });
    const { sizes, bases, air, misfits } = sizesFor(all.map((item) => ({ id: item.key, page: item.page, group: item.group, bubble: item.bubbleKey, size: item.size, step: item.step, fit: fitting(item) })), o.rules);
    const rules = rulesOf(Object.assign({}, o.rules, { air }));
    const touching = TOUCHING * (rules.tight / RULES.tight);
    const open = o.pages ? new Set(o.pages) : null;
    const only = o.only ? new Set(o.only.ids) : null;
    const mine = (item) => item.context === undefined && (!open || open.has(item.doc)) && (!only || (item.doc === o.only.doc && only.has(item.id)));
    const changes = pages.map(() => []);
    // texts: how many it changes; smaller: how many are under their font's size, changed or not
    const told = { texts: 0, resized: 0, smaller: 0, tight: 0, read: all.filter(mine).length, pages: 0, fonts: [], changed: [] };
    const counts = new Map();
    // Each text it may change, as it is now; and the pages no tab shows that it would change
    const states = [];
    const wanted = new Set();
    all.forEach((item) => {
      // No size for it: a font set by eye, a text made larger on purpose. Not a line of it changes.
      const found = sizes.get(item.key);
      if (item.context !== undefined) {
        if (found && (Math.abs(found.size - item.size) > 1e-6 || item.real < touching)) wanted.add(item.context);
        return;
      }
      if (!mine(item)) return;
      states.push({ key: item.key, doc: item.doc, id: item.id, size: item.size, real: item.real, sized: Boolean(found), misfit: misfits.has(item.key) });
      if (!found) return;
      const size = found.size;
      const base = bases.get(item.group);
      if (base && size < base.size) told.smaller++;
      const k = size / item.size;
      const resized = Math.abs(k - 1) > 1e-6;
      if (!resized && item.real >= touching) return;
      const px = item.pixels * k;
      // With the lines it has, where it is: nothing else changes when that leaves it room
      const kept = clearWith(item.text, item.rooms[0], k, item.ends) / px;
      const best = item.rooms.map((room) => bestAt(item.text, room, k));
      const most = Math.max(...best.map((entry) => entry.clear)) / px;
      const change = { ratio: resized ? size / item.exact : 1 };
      let clear = kept;
      if (kept < rules.tight && most > kept + 0.05) {
        // Its lines again, and its middle to the bubble's when that is what gives it room
        const at = best.length > 1 && best[0].clear < Math.min(rules.airy * px, best[1].clear * 0.85) ? 1 : 0;
        const room = item.rooms[at];
        const lines = breaksFor(item.text, room, k, best[at].n, best[at].clear * 0.8);
        if (lines) {
          change.breaks = lines.ends.slice(0, -1).map((end) => item.stops[end - 1]);
          change.x = room.cx;
          change.y = room.cy;
          clear = best[at].clear / px;
        }
      }
      if (!resized && !change.breaks) return;
      if (!change.breaks && item.pinned) change.breaks = item.pinned;
      changes[item.page].push(PS.harmonized(item.layer, item.doc, change));
      told.texts++;
      told.changed.push(item.key);
      if (resized) told.resized++;
      if (clear < rules.tight) told.tight++;
      counts.set(item.group, (counts.get(item.group) || 0) + 1);
    });
    told.pages = changes.filter((list) => list.length).length;
    bases.forEach((base, group) => {
      const texts = all.filter((item) => item.group === group && mine(item));
      if (!texts.length) return;
      told.fonts.push({ font: texts[0].font, size: base.size, was: base.usual, count: texts.length, changed: counts.get(group) || 0, unit: texts[0].unit.unit });
    });
    told.fonts.sort((a, b) => b.count - a.count);
    const unread = [];
    pages.forEach((page) => {
      if (open && !open.has(page.doc)) return;
      page.unread.forEach((id) => {
        if (!only || (page.doc === o.only.doc && only.has(id))) unread.push({ doc: page.doc, id });
      });
    });
    return { docs, changes, told, bases, states, unread, wanted, air };
  };

  // `together`: what the passes of one run share, to be one step of each page's history
  const apply = (planned, together) => {
    planned.docs.forEach((doc, index) => {
      if (planned.changes[index].length) PS.ops.setTexts(doc, planned.changes[index], "Harmonize Text Sizes", together);
    });
  };


  // The size found for each font, kept while the app is open: a chapter set one page at a time
  // has no other page to say what size its bubbles call for. Each { size, asked, fitted }: the
  // room asked for when it was found, and whether it was found for that room, on purpose
  // (`options.refit`) rather than kept from the texts.
  const remembered = new Map();
  // What share of the usual room a room asked for came to, for a chapter: the same on its
  // other pages, and the next time
  const airs = new Map();
  let runs = 0;
  // What tells these pages' chapter from another: `options.chapter` when the app knows it, and
  // pages as wide and as fine
  const chapterOf = (docs, o) => `${o.chapter || ""}|${docs[0] ? `${docs[0].resolution}|${Math.round(docs[0].width / 50)}` : ""}|`;
  const askedOf = (o) => `${(o.rules && o.rules.room) || 0}/${o.rules && o.rules.air > 0 ? o.rules.air : ""}`;
  // What a run on these pages goes by: what is asked, and what was found for these pages before
  const rulesFor = (docs, o) => {
    const chapter = chapterOf(docs, o);
    const asked = askedOf(o);
    const prior = {};
    const fitted = {};
    remembered.forEach((found, key) => {
      if (key.indexOf(chapter) !== 0) return;
      prior[key.slice(chapter.length)] = found.size;
      if (found.fitted && found.asked === asked) fitted[key.slice(chapter.length)] = found.size;
    });
    const rules = Object.assign({ prior, fitted, refit: Boolean(o.refit) }, o.rules);
    if (!o.refit && !(rules.air > 0) && airs.has(chapter + asked)) rules.air = airs.get(chapter + asked);
    return rules;
  };

  // What the last run did to each text of a page, for the page to show it: its size before and
  // now when it was changed, whether it is still too close to its bubble's wall, or whether it
  // couldn't be read. Told of a layer as the run left it: changed since, it has nothing to show.
  //   { changed, was, now, tight, unread }
  // Under half of what a text is asked to keep clear of the wall, no size was found that fits it
  const CRAMPED = 0.5;
  const marked = new WeakMap();
  const marksOf = (doc) => {
    const marks = doc && marked.get(doc);
    if (!marks) return [];
    const found = [];
    doc.state.layers.forEach((layer) => {
      const mark = marks.get(layer);
      if (mark) found.push({ layer, mark });
    });
    return found;
  };
  const clearMarks = (doc) => marked.delete(doc);

  // Harmonize Text Sizes on these pages. Answers what it did.
  const run = (docs, options) => {
    const go = () => {
      const o = options || {};
      const chapter = chapterOf(docs, o);
      const asked = askedOf(o);
      const scope = o.pages || docs;
      const together = "gesture:harmonize:" + ++runs;
      const first = plan(docs, Object.assign({}, o, { rules: rulesFor(docs, o) }));
      apply(first, together);
      airs.set(chapter + asked, first.air);
      first.bases.forEach((base, group) => {
        const before = remembered.get(chapter + group);
        remembered.set(chapter + group, { size: base.size, asked, fitted: Boolean(o.refit) || Boolean(before && before.fitted && before.asked === asked && before.size === base.size) });
      });
      const told = first.told;
      told.air = first.air;
      const was = new Map(first.states.map((state) => [state.key, state.size]));
      const changed = new Set(told.changed);
      // What was just found is what the next passes go by: the sizes, and the room
      const after = Object.assign({}, o, { set: changed, rules: Object.assign(rulesFor(docs, Object.assign({}, o, { refit: false })), { air: first.air }) });
      // Once more, as the page now is: a text that grew leaves less room to the other text of
      // its bubble, and its own letters say more than their measures did. Twice at most.
      let last = first;
      let settled = !told.texts;
      for (let pass = 0; pass < 2 && !settled; pass++) {
        last = plan(docs, after);
        if (!last.told.texts) {
          settled = true;
          break;
        }
        apply(last, together);
        last.told.changed.forEach((key) => changed.add(key));
        told.smaller = last.told.smaller;
        told.tight = last.told.tight;
      }
      // The pages as they are left, for what is told of them
      if (!settled) last = plan(docs, after);
      const cramped = rulesOf(Object.assign({}, o.rules, { air: first.air })).tight * CRAMPED;
      const found = new Map(scope.map((doc) => [doc, new Map()]));
      const note = (doc, id, mark) => {
        if (found.has(doc)) found.get(doc).set(id, mark);
      };
      told.cramped = 0;
      last.states.forEach((state) => {
        const moved = changed.has(state.key);
        // Still close to the wall at the size found for it, or too large for its bubble at
        // every size its font could be given
        const tight = state.misfit || (state.sized && state.real < cramped);
        if (tight) told.cramped++;
        if (moved || tight) note(state.doc, state.id, { changed: moved, was: moved ? was.get(state.key) : state.size, now: state.size, tight });
      });
      last.unread.forEach(({ doc, id }) => note(doc, id, { unread: true }));
      told.unread = last.unread.length;
      found.forEach((byId, doc) => {
        const marks = new WeakMap();
        doc.state.layers.forEach((layer) => {
          if (byId.has(layer.id)) marks.set(layer, byId.get(layer.id));
        });
        if (byId.size) marked.set(doc, marks);
        else marked.delete(doc);
      });
      told.texts = changed.size;
      const touched = new Set(Array.from(changed, (key) => Number(key.split(":")[0])));
      told.pages = touched.size;
      told.docs = docs.filter((doc, index) => touched.has(index));
      delete told.changed;
      // Release uncompressed full-page pixel caches of background chapter pages once done
      docs.forEach((doc) => {
        if (doc !== PS.app.doc) {
          doc.sampleCache = null;
          doc.sampleKey = null;
        }
      });
      return told;
    };
    const waiting = fontsOf(docs);
    return waiting ? waiting.then(go) : Promise.resolve(go());
  };

  // The pages no tab shows (`options.context`) that a run on these pages would change, were
  // they open: their places in `options.context`
  const wanted = async (docs, options) => {
    const o = options || {};
    const waiting = fontsOf(docs);
    if (waiting) await waiting;
    return Array.from(plan(docs, Object.assign({}, o, { rules: rulesFor(docs, o) })).wanted);
  };

  window.TypeRHarmonize = { core: Core, read, digest, plan, apply, run, wanted, marksOf, clearMarks };
})();
