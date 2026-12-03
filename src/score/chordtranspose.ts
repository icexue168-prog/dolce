// **和弦名移调**：`Am7`、`G/B`、`C#m7b5`、`G(Em)`（替代和弦）、`#Fm`（升降号写在字母前）、`bB7`……
//
// 只动「根音」与「斜线低音」两个音名，性质（`m7`、`sus4`、`add9`、`7(b9)`、`omit3`）原样留着——
// 那些是相对根音的级数，不随调走。拼写按目标调挑（`spellPc`），与调号写法同一张表，调号写 D♭ 时和弦不会写成 C♯。
//
// 认不出是音名的（`N.C.`、`%`、空串）返回 null，调用方原样留着——识别结果里常混着这类东西，不能当和弦改。

import { chordStepAlter } from "./harmonyparse";
import { alterOf, LETTER_PC, NAMES_CHORD, spellPc, type Spelling } from "./notespell";

/** 和弦的一个音名：音级字母 + 升降号，`left` = 升降号写在字母前面（`#F`）。 */
interface StepAlter {
  step: string;
  acc: string;
  left: boolean;
}

interface ParsedChord {
  root: StepAlter;
  /** 根音后面到 `/低音` 之前那一串：性质、延伸音、括号里的 `add9`（不含替代和弦的括号） */
  suffix: string;
  bass: StepAlter | null;
}

/** 根音 + 性质 + 可选 `/低音`。根音认不出返回 null。 */
function parseChord(name: string): ParsedChord | null {
  const r = chordStepAlter(name);
  if (!r) return null;
  const root: StepAlter = { step: r.step, acc: r.acc, left: r.left };
  const rest = name.slice(r.len);
  const slash = rest.indexOf("/");
  if (slash < 0) return { root, suffix: rest, bass: null };
  const b = rest.slice(slash + 1);
  const sa = chordStepAlter(b);
  // `/` 后面整串得是音名才算低音（`C/9`、`Dm7/x` 这种认不出，整串当性质留着）
  if (!sa || sa.len !== b.length) return { root, suffix: rest, bass: null };
  return { root, suffix: rest.slice(0, slash), bass: { step: sa.step, acc: sa.acc, left: sa.left } };
}

/** 末尾一对括号里整串是**和弦名**才当替代和弦拆（`G(Em)`、`C(Dm7/Bb)`）；
 *  括号里是延伸音的（`E7(#9)`、`C(add9)`、`Dm7(b9)`）不是，照旧留在性质里。 */
function splitAlt(name: string): { main: string; open: string; alt: string; close: string } | null {
  const close = name.slice(-1);
  if (close !== ")" && close !== "）") return null;
  const open = Math.max(name.lastIndexOf("("), name.lastIndexOf("（"));
  if (open <= 0) return null;
  const main = name.slice(0, open);
  const alt = name.slice(open + 1, -1);
  if (!parseChord(main) || !parseChord(alt)) return null;
  return { main, open: name[open]!, alt, close };
}

/** 一个音名移 `n` 个半音，写法照原来的位置（前置 / 后置、`♯` / `#`）。 */
function shiftStep(sa: StepAlter, n: number, fifths: number, spelling: Spelling): string {
  const pc = LETTER_PC[sa.step] ?? 0;
  const name = spellPc(pc + alterOf(sa.acc) + n, fifths, spelling, NAMES_CHORD);
  // 原文用 `♯♭` 就照印 `♯♭`（MusicXML 读进来的常是这种），用 ASCII 就印 ASCII
  const uni = /[♯♭]/.test(sa.acc);
  const text = uni ? name.replace("#", "♯").replace("b", "♭") : name;
  return sa.left ? text.slice(1) + text[0]! : text;
}

/**
 * 和弦名移 `n` 个半音，在 `fifths` 这个调里拼写。`spelling` 缺省跟调号；C 调没有调号指方向，
 * 用和弦的常用写法（`NAMES_CHORD`：`G/B` 上移二度写 `A/C#` 而不是 `A/D♭`，`Am7` 下移小三度写 `F#m7` 而不是 `G♭m7`）。
 * 认不出是音名、或者 `n` 移完还在原位（整八度）时返回 `null`（调用方据此不动原文）。
 */
export function transposeChordName(name: string, n: number, fifths: number, spelling: Spelling = "auto"): string | null {
  const text = name.trim();
  const k = ((n % 12) + 12) % 12;
  if (!text || k === 0) return null;
  const alt = splitAlt(text);
  if (alt) {
    const main = transposeChordName(alt.main, n, fifths, spelling);
    const inner = transposeChordName(alt.alt, n, fifths, spelling);
    // 替代和弦的音名全认不出时整串不动，不做半截改
    if (main === null || inner === null) return null;
    return main + alt.open + inner + alt.close;
  }
  const p = parseChord(text);
  if (!p) return null;
  const root = shiftStep(p.root, k, fifths, spelling);
  const bass = p.bass ? "/" + shiftStep(p.bass, k, fifths, spelling) : "";
  return root + p.suffix + bass;
}

/** 和弦名里的根音音高（`pc`，0 = C）；认不出返回 null。给「按调内级数写和弦」之类的地方用。 */
export function chordRootPc(name: string): number | null {
  const alt = splitAlt(name.trim());
  const p = parseChord(alt ? alt.main : name.trim());
  return p ? ((LETTER_PC[p.root.step] ?? 0) + alterOf(p.root.acc) + 120) % 12 : null;
}
