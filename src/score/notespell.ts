// **音名拼写**：`pc`（0 = C 起的半音序号）↔ 音名（`Db` / `F#` / `C`）。
//
// 调号的写法（`visual/transpose.ts::retonic`）与和弦移调（`score/chordtranspose.ts`）共用这一份表——
// 同音高的升 / 降两种拼写（`Db` 与 `C#`）在两边各写一张表，迟早漂移成「调号写成 D♭、和弦却写 C♯」。

/** 音级字母 → 半音（C 起）。 */
export const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** 大调式常用写法：黑键除 F♯ 外都写降号（C 调、以及没法按调号定方向的场合）。 */
export const NAMES_MAJOR = ["C", "Db", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

/** 小调式：与关系大调同号的那个写法（D♯m 不写 E♭m）。 */
export const NAMES_MINOR = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "Bb", "B"];

/** 和弦根音在 C 调（没有调号指方向）的常用写法：升四度、降三度与降七度（`C#m7b5`、`Eb`、`Bb7`）。
 *  与调号的写法（`NAMES_MAJOR`，黑键一律降）不同——和弦根音写成 D♭、A♯ 在谱上别扭。 */
export const NAMES_CHORD = ["C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B"];

const NAMES_SHARP = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const NAMES_FLAT = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

/** 升降号怎么挑：`auto` 跟调号，`sharp` / `flat` 一律。 */
export type Spelling = "auto" | "sharp" | "flat";

/** 升降号原文（`#`、`♯`、`b`、`♭`，可叠写）→ alter 值。认不出按 0。 */
export function alterOf(acc: string): number {
  let v = 0;
  for (const c of acc) v += c === "#" || c === "♯" ? 1 : c === "b" || c === "♭" ? -1 : 0;
  return v;
}

/** `pc` 在 `fifths` 这个调里怎么拼：升号调用升号、降号调用降号，C 调（0）用 `neutral` 那张表
 *  （调号用 `NAMES_MAJOR`，和弦根音用 `NAMES_CHORD`）。 */
export function spellPc(pc: number, fifths: number, spelling: Spelling = "auto", neutral: readonly string[] = NAMES_MAJOR): string {
  const i = (((pc % 12) + 12) % 12) | 0;
  const table = spelling === "sharp" ? NAMES_SHARP : spelling === "flat" ? NAMES_FLAT : fifths > 0 ? NAMES_SHARP : fifths < 0 ? NAMES_FLAT : neutral;
  return table[i]!;
}

/** 音名（`Db` / `F#` / `bB`，升降号前后都认）→ alter 值；不是音名返回 null。 */
export function alterOfName(name: string): number | null {
  const m = /^([#♯b♭]*)([A-G])([#♯b♭]*)$/.exec(name);
  return m ? alterOf(m[1]! + m[3]!) : null;
}
