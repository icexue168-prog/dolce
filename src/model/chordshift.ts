// **和弦记号移调**（模型那一路：`.musicxml`）。文本格式在原文上改（`editor/visual/transpose.ts::chordPatches`），
// 两边认和弦名、挑升降号是同一份（`score/chordtranspose.ts`、`score/notespell.ts`），不会一边写成 D♭、一边写成 C♯。
//
// 调号是「移过去之后」的：`transposeScore` 先把每处 `<key>` 换掉，这里按换好的调号拼写和弦，
// 所以整个动作放在同一个 `commit` 里（一步撤销、一次写回）。

import { transposeChordName } from "../score/chordtranspose";
import { harmonyToText } from "../score/harmonyparse";
import { alterOf, LETTER_PC, NAMES_CHORD, spellPc, type Spelling } from "../score/notespell";
import type { Element, ElementId, Harmony, ScoreDoc } from "./doc";

export interface ChordShiftOpts {
  /** 和弦名的升降号怎么挑（缺省跟调号） */
  spelling?: Spelling;
}

/** 一个音名（`step` + `alter`）移 `n` 个半音后怎么拼。C 调用和弦的常用写法（`NAMES_CHORD`，与文本那一路同一张表，
 *  不然同一份谱在 123 里写成 `A/C#`、在 MusicXML 里写成 `A/D♭`）。 */
function shiftStepName(step: string, alter: number, n: number, fifths: number, spelling: Spelling): { step: string; alter: number } {
  const name = spellPc((LETTER_PC[step] ?? 0) + alter + n, fifths, spelling, NAMES_CHORD);
  return { step: name[0]!, alter: alterOf(name.slice(1)) };
}

/** 一个和弦记号移 `n` 个半音：根音、斜线低音、替代和弦（双排的上排 / `G(Em)` 括号里那个）一起，
 *  有原文 `text` 的也一起换（`text` 是面上印的那一份）。返回改动了几处音名。 */
function shiftHarmony(h: Harmony, n: number, fifths: number, spelling: Spelling): number {
  let moved = 0;
  const before = harmonyToText(h, "ascii");
  const root = shiftStepName(h.root.step, h.root.alter, n, fifths, spelling);
  if (root.step !== h.root.step || root.alter !== h.root.alter) moved++;
  h.root.step = root.step;
  h.root.alter = root.alter;
  if (h.bass) {
    const bass = shiftStepName(h.bass.step, h.bass.alter, n, fifths, spelling);
    if (bass.step !== h.bass.step || bass.alter !== h.bass.alter) moved++;
    h.bass.step = bass.step;
    h.bass.alter = bass.alter;
  }
  if (h.text) {
    // 认不出是音名的（`N.C.`、只写了后缀的 `m7`）原样留着
    const next = transposeChordName(h.text, n, fifths, spelling);
    if (next && next !== h.text) {
      h.text = next;
      moved++;
    }
  }
  if (h.alt) moved += shiftHarmony(h.alt, n, fifths, spelling);
  // 印出来的名字里还有结构没覆盖到的东西：MusicXML 把同排替代和弦塞在 `<kind text="(Em)">` 里
  // （`G(Em)` 的括号那串不是 `Harmony.alt`），结构移完仍是 `A(Em)`，而整串移过去应是 `A(F#m)`。
  // 这时以**印出来的名字**为准写进 `text`（写出端也按它写，`A(F#m)`）。
  if (!h.text) {
    const want = transposeChordName(before, n, fifths, spelling);
    const now = harmonyToText(h, "ascii");
    if (want && want !== before && want !== now) {
      const head = `${h.root.step}${h.root.alter > 0 ? "#".repeat(h.root.alter) : h.root.alter < 0 ? "b".repeat(-h.root.alter) : ""}`;
      // 根音结构已经移过，把整串移调后根音**之后**那一截写回 `kindText`（写出端按它写 `<kind text>`），
      // 同时留一份原文 `text`（排版与「印出来是什么」都以它为准）
      if (want.startsWith(head)) {
        h.kindText = want.slice(head.length);
        h.text = want;
        moved++;
      }
    }
  }
  return moved;
}

/** 每个和弦记号带着它那一处的调号走一遍。`visit` 返回 false 就停。 */
function eachHarmony(doc: ScoreDoc, visit: (h: Harmony, el: Element, fifths: number) => boolean): void {
  for (const song of doc.songs) {
    for (const part of song.parts) {
      let fifths = song.key?.fifths ?? 0;
      for (const m of part.measures) {
        if (m.attrs?.key) fifths = m.attrs.key.fifths;
        for (const el of m.elements) {
          if (el.harmony && !visit(el.harmony, el, fifths)) return;
        }
      }
    }
  }
}

/** 这份谱里有没有和弦记号（移调对话框据此决定「和弦记号一起移」能不能勾）。 */
export function hasHarmonies(doc: ScoreDoc | null): boolean {
  if (!doc) return false;
  let found = false;
  eachHarmony(doc, () => {
    found = true;
    return false;
  });
  return found;
}

/** 全曲和弦记号移 `n` 个半音（`.musicxml`）。调号要已经换好了。返回改了几处。 */
export function transposeDocHarmonies(doc: ScoreDoc, n: number, opts: ChordShiftOpts = {}): number {
  const spelling = opts.spelling ?? "auto";
  const k = ((n % 12) + 12) % 12;
  if (k === 0) return 0;
  let moved = 0;
  eachHarmony(doc, (h, _el, fifths) => {
    moved += shiftHarmony(h, k, fifths, spelling);
    return true;
  });
  return moved;
}

/** 只移这些音上的和弦记号（选区）。返回改了几处。 */
export function transposeChordHarmonies(doc: ScoreDoc, ids: readonly ElementId[], n: number, opts: ChordShiftOpts = {}): number {
  const spelling = opts.spelling ?? "auto";
  const k = ((n % 12) + 12) % 12;
  if (k === 0) return 0;
  const wanted = new Set(ids);
  let moved = 0;
  eachHarmony(doc, (h, el, fifths) => {
    if (wanted.has(el.id)) moved += shiftHarmony(h, k, fifths, spelling);
    return true;
  });
  return moved;
}
