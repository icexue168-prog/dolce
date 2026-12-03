// **移调**：全曲换调，或选中的音移几个半音；**和弦记号**可以一起移（`score/chordtranspose.ts`）。
//
// 全曲：每处调号按同一个音程换（主音取常用写法，`model/edit.ts::transposeFifths`）；简谱各格式唱名不变，只改调号，
// ABC 的音名是绝对的，按新调号把每个音重写一遍（解析出的唱名不变、换个调号写回去就是移过去的音名）。
// 选区：音移几个半音、调号不动（`ops.ts::shiftSemitones`）。MusicXML 两样都在模型上改（`model/edit.ts`）。
// 和弦名是与调走的东西（简谱的唱名不是），跟着一起移时按**移过去那个调**的调号拼写，调号写成 D♭ 时和弦不会写成 C♯。
// 也能只移和弦、调号不动（变调夹那种用法，`chordsOnly`）。

import { labeled, showFormDialog } from "../dialogs";
import { type MsgKey, t as tr } from "../../i18n";
import { transposeFifths } from "../../model/edit";
import { transposeChordName } from "../../score/chordtranspose";
import { alterOf, LETTER_PC, NAMES_MAJOR, NAMES_MINOR, type Spelling } from "../../score/notespell";
import { keyFifthsAt } from "./dialect";
import { type EditCtx, type EditOutcome, chordNameOf, isError, mapper, noteCtx, notesIn, rewriteToken, shiftSemitones } from "./ops";
import type { SyncEntry } from "../sync";

/** 移调时和弦记号怎么办。 */
export interface TransposeOpts {
  /** 和弦记号一起移 */
  chords?: boolean;
  /** 和弦名的升降号怎么挑（缺省跟调号；`tx.spelling.*` 那三条同一套说法） */
  spelling?: Spelling;
  /** 调号与音都不动，只换和弦（变调夹那种用法） */
  chordsOnly?: boolean;
  /** 只动这一段原文里的和弦（原文偏移）；缺省全曲 */
  range?: { from: number; to: number };
  /** 选中的音 id：它们的和弦名落在选区外面（写在音前面）也跟着移 */
  ids?: ReadonlySet<number>;
}

/** 调号的写法里把主音移 `n` 个半音：简谱式 `1=bB`（升降号在前）、ABC 式 `Bb`/`F#m`（在后）。认不出主音返回 null。 */
export function retonic(value: string, n: number): string | null {
  // 升降号在前（`1=bB`）或在后（文本谱 `1=Eb`），照原来的位置写
  const jp = /(1\s*=\s*)([#b♯♭]?)([A-G])([#b♯♭]?)/.exec(value);
  if (jp) {
    const pc = (((LETTER_PC[jp[3]!]! + alterOf(jp[2] || jp[4]!) + n) % 12) + 12) % 12;
    const name = NAMES_MAJOR[pc]!;
    const tonic = name.length > 1 && !jp[4] ? name[1] + name[0]! : name;
    return value.slice(0, jp.index) + jp[1] + tonic + value.slice(jp.index + jp[0].length);
  }
  const abc = /^(\s*)([A-G])([#b]?)/.exec(value);
  if (!abc) return null;
  const rest = value.slice(abc[0].length);
  const minor = /^\s*(m(?!aj|ix)|min)/i.test(rest);
  const pc = (((LETTER_PC[abc[2]!]! + alterOf(abc[3]!) + n) % 12) + 12) % 12;
  return abc[1] + (minor ? NAMES_MINOR : NAMES_MAJOR)[pc]! + rest;
}

/** 调号（升号个数）对应的大调主音写法（给对话框标「→ 1=D」）。 */
export function tonicName(fifths: number): string {
  return NAMES_MAJOR[(((fifths * 7) % 12) + 12) % 12]!.replace(/^([A-G])([#b])$/, "$2$1");
}

/** ABC 家族（123 / ABC）每处 `K:` 的值：行首的 `K:` 与行内的 `[K:…]`。 */
function abcKeyFields(text: string): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const m of text.matchAll(/^[ \t]*K:[ \t]*([^\n%]*)/gm)) {
    const v = m[1]!.replace(/\s+$/, "");
    const from = m.index! + m[0].length - m[1]!.length;
    out.push({ from, to: from + v.length });
  }
  for (const m of text.matchAll(/\[K:([^\]\n]*)\]/g)) out.push({ from: m.index! + 3, to: m.index! + 3 + m[1]!.length });
  return out;
}

/** 原文里每处写调号的值（ABC 家族的 `K:` 与 `[K:…]`，其余格式取文件头里的调号字段）。转记（`transcription.ts`）也用。 */
export function keyFields(ctx: EditCtx, text: string): { from: number; to: number }[] {
  return ctx.dialect.measure
    ? abcKeyFields(text)
    : (ctx.dialect.headerFields?.(text) ?? []).filter((f) => f.role === "key" || f.role === "keytime");
}

// ───────────────────────── 和弦记号 ─────────────────────────

/** 原文里的和弦名条目（主和弦与双排的上排 `harmonyUpper`），按原文顺序。 */
function chordEntries(ctx: EditCtx): SyncEntry[] {
  return ctx.sync.ordered().filter((e) => e.kind === "mark" && (e.markKind === "harmony" || e.markKind === "harmonyUpper"));
}

/** 这份谱的和弦名在原文里能不能按段改（jianpu-ly 的和弦在 `chords=` 行上，没有逐处的原文区间，移不了）。
 *  移调对话框据此决定「和弦记号一起移」能不能勾。 */
export function hasChordEntries(ctx: EditCtx): boolean {
  return chordEntries(ctx).length > 0;
}

/**
 * 原文里和弦名条目移 `n` 个半音的补丁。
 * `fifthsOf` 给出每处按哪个调拼写（缺省按那处自己的调号）；`from`/`to` 限一个范围（选区），缺省全曲；
 * `ids` 是选中的音——它们的和弦名落在选区外面（写在音前面）也跟着移。
 */
function chordPatches(
  ctx: EditCtx,
  n: number,
  opts: { from?: number; to?: number; ids?: ReadonlySet<number>; fifthsOf?: (pos: number) => number; spelling?: Spelling } = {},
): { from: number; to: number; insert: string }[] {
  const spelling = opts.spelling ?? "auto";
  const ranged = opts.from !== undefined || opts.to !== undefined;
  const out: { from: number; to: number; insert: string }[] = [];
  for (const e of chordEntries(ctx)) {
    if (ranged && (e.from < (opts.from ?? 0) || e.from >= (opts.to ?? Number.MAX_SAFE_INTEGER)) && !opts.ids?.has(e.id)) continue;
    const raw = ctx.state.doc.sliceString(e.from, e.to);
    const cur = e.name ?? chordNameOf(ctx, e);
    const next = transposeChordName(cur, n, (opts.fifthsOf ?? ((pos: number) => keyFifthsAt(ctx.doc, pos)))(e.from), spelling);
    if (!next || next === cur) continue;
    // 只换原文里那段名字：引号（ABC 的 `"Am7"`）、`hx:` 前缀、后面的空格都照旧
    const at = raw.indexOf(cur);
    if (at < 0) continue;
    const insert = raw.slice(0, at) + next + raw.slice(at + cur.length);
    if (insert !== raw) out.push({ from: e.from, to: e.to, insert });
  }
  return out;
}

/** 全曲移 `n` 个半音（文本格式）：每处调号换主音；音名是绝对的格式（ABC）按新调号重写每个音；和弦按 `opts`。 */
export function transposeText(ctx: EditCtx, n: number, opts: TransposeOpts = {}): EditOutcome {
  const text = ctx.state.doc.toString();
  const changes: { from: number; to: number; insert: string }[] = [];
  // **只换和弦**：调号、音都不动，所以也就没有「找不到调号」这回事
  if (!opts.chordsOnly) {
    const fields = keyFields(ctx, text);
    let keys = 0;
    for (const f of fields) {
      const v = text.slice(f.from, f.to);
      const nv = retonic(v, n);
      if (nv === null) continue;
      keys++;
      if (nv !== v) changes.push({ from: f.from, to: f.to, insert: nv });
    }
    if (!keys) return { error: tr("tp.noKey") };
    const tonicMidi = ctx.dialect.tonicMidi;
    for (const e of ctx.sync.ordered()) {
      if (e.kind !== "note") continue;
      const src = text.slice(e.from, e.to);
      const nc = noteCtx(ctx, e.from);
      const nf = transposeFifths(nc.fifths, n);
      // 音名绝对的格式：唱名不变、换了主音，主音所在八度另有约定（`wrOf`）——按实际音高差补八度，往下移就是往下
      const oct = tonicMidi ? Math.round((n - (tonicMidi(nf) - tonicMidi(nc.fifths))) / 12) : 0;
      const out = rewriteToken({ ...ctx.dialect, printNote: (t, c) => ctx.dialect.printNote(t, { ...c, fifths: nf }) }, src, nc, (t) => {
        if (t.degree !== 0) t.octave += oct;
        return t;
      });
      if (typeof out === "string" && out !== src) changes.push({ from: e.from, to: e.to, insert: out });
    }
  }
  if (opts.chords) {
    // 调号跟着移时按**新调**拼写（升号调的和弦写升号），只换和弦时按现在的调
    const fifthsOf = (pos: number): number => {
      const local = keyFifthsAt(ctx.doc, pos);
      return opts.chordsOnly ? local : transposeFifths(local, n);
    };
    changes.push(...chordPatches(ctx, n, { ...opts.range, ids: opts.ids, spelling: opts.spelling, fifthsOf }));
  }
  if (!changes.length) return { error: tr(opts.chordsOnly ? "ct.noChord" : "tp.octave") };
  changes.sort((a, b) => a.from - b.from);
  const cs = ctx.state.changes(changes);
  const sel = ctx.state.selection.main;
  return { changes, anchor: cs.mapPos(sel.anchor, -1), head: cs.mapPos(sel.head, 1) };
}

/** 选中的音移 `n` 个半音（`shiftSemitones`）；`opts.chords` 时这些音上的和弦一起移（调号不动）。 */
export function shiftSelection(ctx: EditCtx, from: number, to: number, n: number, opts: TransposeOpts = {}): EditOutcome {
  const out = shiftSemitones(ctx, from, to, n);
  if (!opts.chords || isError(out)) return out;
  const extra = chordPatches(ctx, n, { from, to, ids: new Set(notesIn(ctx, from, to).map((e) => e.id)), spelling: opts.spelling });
  if (!extra.length) return out;
  const changes = [...out.changes, ...extra].sort((a, b) => a.from - b.from);
  const sel = ctx.state.selection.main;
  const map = mapper(ctx.state, changes);
  return { changes, anchor: map(sel.anchor, -1), head: map(sel.head, 1) };
}

// ───────────────────────── 对话框 ─────────────────────────

const INTERVALS = ["", "m2", "M2", "m3", "M3", "P4", "A4", "P5", "m6", "M6", "m7", "M7", "P8"] as const;

/** 「移多少」那个下拉：±1–12 个半音，标出移过去是几调。返回它自己（`refresh` 换范围时重填）。 */
function intervalSelect(fifths: number, showTarget: () => boolean): { el: HTMLSelectElement; refresh: () => void } {
  const by = document.createElement("select");
  const refresh = (): void => {
    const keep = by.value;
    by.replaceChildren();
    for (const dir of [1, -1]) {
      for (let k = 1; k <= 12; k++) {
        const n = dir * k;
        const o = document.createElement("option");
        o.value = String(n);
        const to = showTarget() && k < 12 ? `　→ 1=${tonicName(transposeFifths(fifths, n))}` : "";
        o.textContent = tr("tp.option", { dir: tr(dir > 0 ? "tp.up" : "tp.down"), iv: tr(`tp.iv.${INTERVALS[k]!}` as MsgKey), k, to });
        by.append(o);
      }
    }
    by.value = keep || "2";
  };
  refresh();
  return { el: by, refresh };
}

const SPELLINGS: readonly [Spelling, MsgKey][] = [["auto", "tx.spelling.key"], ["sharp", "tx.spelling.sharp"], ["flat", "tx.spelling.flat"]];

/** 和弦名升降号怎么挑的下拉。 */
function spellingSelect(): HTMLSelectElement {
  const el = document.createElement("select");
  for (const [v, label] of SPELLINGS) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = tr(label);
    el.append(o);
  }
  return el;
}

/** 提示行（`.modal-hint` 的样式）。 */
function hintLine(text: string): HTMLElement {
  const hint = document.createElement("div");
  hint.className = "modal-hint";
  hint.textContent = text;
  return hint;
}

/** 「移哪些」那个下拉。`hasSelection` 为假时「选中的」不可选。 */
function scopeSelect(hasSelection: boolean, allLabel: string, selLabel: string): HTMLSelectElement {
  const scope = document.createElement("select");
  for (const [v, label] of [["all", allLabel], ["sel", selLabel]] as const) {
    const o = document.createElement("option");
    o.value = v;
    o.textContent = label;
    if (v === "sel") o.disabled = !hasSelection;
    scope.append(o);
  }
  if (hasSelection) scope.value = "sel";
  return scope;
}

/**
 * 移调对话框。`fifths` 是现在的主调号（标出移过去是几调）；`hasSelection` 时可选「只移选中的音」；
 * `hasChords` 时「和弦记号一起移」可勾（缺省勾上——和弦是绝对音名，不跟着移就对不上了）。
 * 确定后回调 `run(全曲?, 半音数, 选项)`。
 */
export function showTransposeDialog(fifths: number, hasSelection: boolean, hasChords: boolean, run: (whole: boolean, n: number, opts: TransposeOpts) => void): void {
  const body = document.createElement("div");
  body.className = "settings-form";
  const scope = scopeSelect(hasSelection, tr("tp.all"), tr("tp.sel"));
  // 「→ 1=D」只在全曲换调时标：只移选中的音、调号不动
  const by = intervalSelect(fifths, () => scope.value === "all");
  scope.addEventListener("change", by.refresh);
  const chords = document.createElement("input");
  chords.type = "checkbox";
  chords.checked = hasChords;
  chords.disabled = !hasChords;
  const spelling = spellingSelect();
  spelling.disabled = !chords.checked;
  chords.addEventListener("change", () => {
    spelling.disabled = !chords.checked;
  });
  body.append(
    labeled(tr("tp.scope"), scope),
    labeled(tr("tp.by"), by.el),
    labeled(tr("tp.chords"), chords),
    labeled(tr("tp.spelling"), spelling),
  );
  if (!hasChords) body.append(hintLine(tr("tp.noChords")));
  body.append(hintLine(tr("tp.hint", { key: tonicName(fifths) })));
  showFormDialog(tr("tp.title"), body, () =>
    run(scope.value === "all", Number(by.el.value), { chords: chords.checked, spelling: spelling.value as Spelling }));
}

/**
 * **和弦转调**对话框：只换和弦名（`Am7` → `Bm7`），调号可跟着换也可以不动（变调夹那种用法：
 * 谱面还是 1=C，和弦换成按别调指法弹的那一套）。`run(全曲?, 半音数, 选项)`。
 */
export function showChordTransposeDialog(fifths: number, hasSelection: boolean, run: (whole: boolean, n: number, opts: TransposeOpts) => void): void {
  const body = document.createElement("div");
  body.className = "settings-form";
  const scope = scopeSelect(hasSelection, tr("ct.all"), tr("ct.sel"));
  // 调号不跟着换时「→ 1=D」没有意义，列表跟着勾选状态重填
  const keyMove = document.createElement("input");
  keyMove.type = "checkbox";
  keyMove.checked = true;
  const by = intervalSelect(fifths, () => scope.value === "all" && keyMove.checked);
  const spelling = spellingSelect();
  scope.addEventListener("change", () => {
    by.refresh();
    keyMove.disabled = scope.value !== "all";
    if (scope.value !== "all") keyMove.checked = false;
  });
  keyMove.addEventListener("change", by.refresh);
  body.append(
    labeled(tr("ct.scope"), scope),
    labeled(tr("ct.by"), by.el),
    labeled(tr("ct.keyMove"), keyMove),
    labeled(tr("tp.spelling"), spelling),
    hintLine(tr("ct.hint", { key: tonicName(fifths) })),
  );
  showFormDialog(tr("ct.title"), body, () =>
    run(scope.value === "all", Number(by.el.value), { chords: true, chordsOnly: !keyMove.checked, spelling: spelling.value as Spelling }));
}
